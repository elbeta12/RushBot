// ============================================================
//  RUSHBEAT BOT v5.0
//  Firebase REST · discord.js v14
//  v5: quitado /top y /afiliados, /editar_config, bienvenidas,
//  status bot, fix dobles fichajes, fixture multi-partido/día,
//  sin rastro de tags en actualizaciones web
// ============================================================

const {
    Client, GatewayIntentBits, EmbedBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle,
    PermissionFlagsBits, SlashCommandBuilder
} = require('discord.js');
require('dotenv').config();

let _fetch;
(async () => {
    _fetch = typeof globalThis.fetch !== 'undefined'
        ? globalThis.fetch
        : (await import('node-fetch')).default;
})();
async function getFetch() {
    while (!_fetch) await new Promise(r => setTimeout(r, 100));
    return _fetch;
}

const FB_URL  = process.env.FIREBASE_URL  || 'https://datos-53cd1-default-rtdb.firebaseio.com';
const FB_AUTH = process.env.FIREBASE_AUTH || '';

async function fbReq(method, path, body = null) {
    const fetch = await getFetch();
    const auth  = FB_AUTH ? `?auth=${FB_AUTH}` : '';
    const url   = `${FB_URL}/${path}.json${auth}`;
    const opts  = { method, headers: { 'Content-Type': 'application/json' } };
    if (body !== null) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    if (!res.ok) throw new Error(`Firebase ${method} /${path} → ${res.status}`);
    return res.json();
}

const fbGet    = p       => fbReq('GET',    p);
const fbSet    = (p, d)  => fbReq('PUT',    p, d);
const fbPatch  = (p, d)  => fbReq('PATCH',  p, d);
const fbDelete = p       => fbReq('DELETE', p);

async function fbPush(p, d) {
    const r = await fbReq('POST', p, d);
    if (r?.name) { await fbPatch(`${p}/${r.name}`, { _id: r.name }); return r.name; }
    return null;
}
async function fbList(p) {
    const v = await fbGet(p).catch(() => null);
    if (!v || typeof v !== 'object') return [];
    return Object.entries(v).map(([k, val]) => val ? { ...val, _key: k } : null).filter(Boolean);
}

// ── DB helpers ──────────────────────────────────────────────
const getConfig  = ()    => fbGet('bot/config').catch(() => ({}));
const saveConfig = d     => getConfig().then(c => fbSet('bot/config', { ...c, ...d }));

const getEquipo    = rid       => fbGet(`bot/equipos/${rid}`).catch(() => null);
const getAllEquipos = ()        => fbList('bot/equipos');
const saveEquipo   = (rid, d)  => fbSet(`bot/equipos/${rid}`, { ...d, roleId: rid });
const deleteEquipo = rid       => fbDelete(`bot/equipos/${rid}`);

async function getStats(id) {
    let s = await fbGet(`bot/stats/${id}`).catch(() => null);
    if (!s) {
        s = { id, goles: 0, asistencias: 0, cs: 0, partidos: 0, mvps: 0, amarillas: 0, rojas: 0 };
        await fbSet(`bot/stats/${id}`, s).catch(() => {});
    }
    return s;
}
const saveFichaje    = (id, d)  => fbSet(`bot/fichajes/${id}`, { ...d, id });
const deleteFichaje  = id       => fbDelete(`bot/fichajes/${id}`).catch(() => {});
const getRenuncia    = id       => fbGet(`bot/renuncias/${id}`).catch(() => null);
const saveRenuncia   = id       => fbSet(`bot/renuncias/${id}`, { id, fecha: new Date().toISOString() });
const deleteRenuncia = id       => fbDelete(`bot/renuncias/${id}`).catch(() => {});
const getTraspaso    = k        => fbGet(`bot/traspasos/${k}`).catch(() => null);
const saveTraspaso   = d        => fbPush('bot/traspasos', { ...d, fecha: new Date().toISOString() });
const updateTraspaso = (k, d)   => fbPatch(`bot/traspasos/${k}`, d);
const logAction = (t, j, e, d, tag = '') => fbPush('bot/historial', {
    tipo: t, jugadorId: j, discordTag: tag, equipoId: e || '', desc: d,
    fecha: new Date().toISOString()
}).catch(() => {});

// ── Utils ────────────────────────────────────────────────────
const count   = (guild, roleId) => guild.members.cache.filter(m => m.roles.cache.has(roleId) && !m.user.bot).size;
const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return iso || '—'; } };

async function teamOf(guild, member) {
    const eq = await getAllEquipos();
    const ids = [...member.roles.cache.keys()];
    return eq.find(e => ids.includes(e.roleId)) || null;
}
async function sendLog(guild, cfg, embed) {
    if (!cfg?.canalLogId) return;
    const ch = guild.channels.cache.get(cfg.canalLogId);
    if (ch) ch.send({ embeds: [embed] }).catch(() => {});
}
async function safeDefer(i, ephemeral = true) {
    try { await i.deferReply({ flags: ephemeral ? 64 : 0 }); return true; }
    catch (e) { console.error(`[defer] /${i.commandName}:`, e.message); return false; }
}
async function limpiarNick(m) {
    if (m.user.bot || m.id === m.guild.ownerId) return;
    const nick  = m.nickname || m.user.username;
    const clean = nick.replace(/^[A-Z0-9]{2,4}\s*\|\s*/i, '').trim();
    if (clean !== nick) await m.setNickname(clean).catch(() => {});
}
async function ponerNick(m, abrev) {
    if (m.user.bot || m.id === m.guild.ownerId) return;
    const base = (m.nickname || m.user.username).replace(/^[A-Z0-9]{2,4}\s*\|\s*/i, '').trim();
    await m.setNickname(`${abrev} | ${base}`).catch(() => {});
}

// ── Polling — solo anuncios del panel web ──────────────────
let pollGuild = null;
function startPolling(guild) {
    pollGuild = guild;
    setInterval(async () => {
        const cfg = await getConfig().catch(() => ({}));
        try {
            const anns = await fbList('bot/anuncios');
            for (const ann of anns.filter(a => !a.enviado)) {
                const ch = pollGuild?.channels.cache.get(cfg.canalAnunciosId);
                if (!ch) break;
                const embed = new EmbedBuilder().setColor(0xF0B429).setTitle(ann.titulo || 'Anuncio oficial');
                if (ann.texto) embed.setDescription(ann.texto);
                await ch.send({ embeds: [embed] }).catch(() => {});
                await fbPatch(`bot/anuncios/${ann._key}`, { enviado: true });
            }
        } catch {}
    }, 30_000);
    console.log('Polling de anuncios activo');
}

// ── Cliente ──────────────────────────────────────────────────
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
    ],
});

// ── Comandos ─────────────────────────────────────────────────
function buildCommands() {
    return [
        new SlashCommandBuilder().setName('config').setDescription('Configura roles, canales y notificaciones')
            .addRoleOption(o => o.setName('agente_libre').setDescription('Rol Agente Libre').setRequired(true))
            .addRoleOption(o => o.setName('jugador').setDescription('Rol Jugador').setRequired(true))
            .addRoleOption(o => o.setName('dt').setDescription('Rol Director Tecnico').setRequired(true))
            .addChannelOption(o => o.setName('canal_mercado').setDescription('Canal de fichajes').setRequired(true))
            .addChannelOption(o => o.setName('canal_log').setDescription('Canal de logs').setRequired(false))
            .addChannelOption(o => o.setName('canal_bienvenidas').setDescription('Canal de bienvenidas').setRequired(false))
            .addChannelOption(o => o.setName('canal_anuncios').setDescription('Canal anuncios del panel web').setRequired(false))
            .addStringOption(o => o.setName('temporada').setDescription('Temporada (ej: T2)').setRequired(false))
            .addIntegerOption(o => o.setName('max_jugadores').setDescription('Max jugadores (def: 15)').setRequired(false).setMinValue(1))
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder().setName('editar_config').setDescription('Edita campos específicos sin reescribir toda la configuración')
            .addChannelOption(o => o.setName('canal_mercado').setDescription('Canal de fichajes').setRequired(false))
            .addChannelOption(o => o.setName('canal_log').setDescription('Canal de logs').setRequired(false))
            .addChannelOption(o => o.setName('canal_bienvenidas').setDescription('Canal de bienvenidas').setRequired(false))
            .addChannelOption(o => o.setName('canal_anuncios').setDescription('Canal anuncios del panel web').setRequired(false))
            .addStringOption(o => o.setName('temporada').setDescription('Temporada (ej: T2)').setRequired(false))
            .addIntegerOption(o => o.setName('max_jugadores').setDescription('Max jugadores').setRequired(false).setMinValue(1))
            .addRoleOption(o => o.setName('agente_libre').setDescription('Rol Agente Libre').setRequired(false))
            .addRoleOption(o => o.setName('jugador').setDescription('Rol Jugador').setRequired(false))
            .addRoleOption(o => o.setName('dt').setDescription('Rol Director Tecnico').setRequired(false))
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder().setName('crear_equipo').setDescription('Registra un nuevo equipo')
            .addRoleOption(o => o.setName('rol').setDescription('Rol del equipo').setRequired(true))
            .addStringOption(o => o.setName('abreviacion').setDescription('Abrev 2-4 letras (ej: FLY)').setRequired(true).setMinLength(2).setMaxLength(4))
            .addStringOption(o => o.setName('logo').setDescription('URL del logo').setRequired(false))
            .addChannelOption(o => o.setName('canal').setDescription('Canal del equipo').setRequired(false))
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder().setName('editar_equipo').setDescription('Edita los datos de un equipo')
            .addRoleOption(o => o.setName('equipo').setDescription('Rol del equipo').setRequired(true))
            .addStringOption(o => o.setName('abreviacion').setDescription('Nueva abreviacion').setRequired(false))
            .addStringOption(o => o.setName('logo').setDescription('Nueva URL logo').setRequired(false))
            .addChannelOption(o => o.setName('canal').setDescription('Nuevo canal').setRequired(false))
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder().setName('eliminar_equipo').setDescription('Elimina un equipo')
            .addRoleOption(o => o.setName('equipo').setDescription('Rol del equipo').setRequired(true))
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder().setName('fichar').setDescription('Envia oferta de fichaje a un agente libre')
            .addUserOption(o => o.setName('jugador').setDescription('Jugador a fichar').setRequired(true)),

        new SlashCommandBuilder().setName('baja').setDescription('Da de baja a un jugador de tu equipo')
            .addUserOption(o => o.setName('jugador').setDescription('Jugador').setRequired(true))
            .addStringOption(o => o.setName('motivo').setDescription('Motivo').setRequired(false)),

        new SlashCommandBuilder().setName('renuncia').setDescription('Renuncia a tu equipo (bloqueo 7 dias)'),

        new SlashCommandBuilder().setName('solicitar_traspaso').setDescription('Solicita el traspaso de un jugador')
            .addUserOption(o => o.setName('jugador').setDescription('Jugador').setRequired(true)),

        new SlashCommandBuilder().setName('cancelar_traspaso').setDescription('Cancela un traspaso pendiente')
            .addStringOption(o => o.setName('id').setDescription('ID del traspaso').setRequired(true))
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder().setName('web').setDescription('Muestra el link de la web oficial'),

        new SlashCommandBuilder().setName('vincular').setDescription('Vincula tu cuenta de Discord con la web de la liga')
            .addStringOption(o => o.setName('codigo').setDescription('Codigo de 8 caracteres de tu perfil web').setRequired(true)),

        new SlashCommandBuilder().setName('partidos').setDescription('Anuncia un partido entre dos equipos')
            .addRoleOption(o => o.setName('local').setDescription('Equipo local').setRequired(true))
            .addRoleOption(o => o.setName('visitante').setDescription('Equipo visitante').setRequired(true))
            .addStringOption(o => o.setName('fecha').setDescription('Fecha y hora (ej: Sabado 8PM)').setRequired(false))
            .addStringOption(o => o.setName('link').setDescription('Link donde se jugara').setRequired(false))
            .addStringOption(o => o.setName('jornada').setDescription('Jornada (ej: J5)').setRequired(false)),

        new SlashCommandBuilder().setName('fixture').setDescription('Genera el fixture completo de la liga automáticamente')
            .addIntegerOption(o => o.setName('partidos_por_dia').setDescription('Partidos por día (def: 2)').setRequired(false).setMinValue(1).setMaxValue(8))
            .addStringOption(o => o.setName('dias').setDescription('Días separados por coma (ej: Sabado,Domingo)').setRequired(false))
            .addStringOption(o => o.setName('hora').setDescription('Hora de los partidos (ej: 8PM)').setRequired(false))
            .addStringOption(o => o.setName('jornada_inicio').setDescription('Jornada inicial (def: J1)').setRequired(false))
            .addChannelOption(o => o.setName('canal_publicar').setDescription('Canal donde publicar el fixture').setRequired(false))
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

        new SlashCommandBuilder().setName('equipos').setDescription('Lista todos los equipos'),

        new SlashCommandBuilder().setName('plantilla').setDescription('Ver plantilla de un equipo')
            .addRoleOption(o => o.setName('equipo').setDescription('Rol del equipo (vacío = tu equipo)').setRequired(false)),

        new SlashCommandBuilder().setName('libre').setDescription('Agentes libres disponibles'),

        new SlashCommandBuilder().setName('perfil').setDescription('Perfil y stats de un jugador')
            .addUserOption(o => o.setName('jugador').setDescription('Jugador (vacío = tú)').setRequired(false)),

        new SlashCommandBuilder().setName('historial').setDescription('Historial del mercado')
            .addUserOption(o => o.setName('jugador').setDescription('Jugador (vacío = general)').setRequired(false)),
    ];
}

// ── READY ─────────────────────────────────────────────────────
client.once('ready', async () => {
    console.log(`Bot activo: ${client.user.tag}`);
    client.user.setPresence({
        activities: [{ name: '⚽ Liga Rushbet 2026 · rushbet-silk.vercel.app', type: 0 }],
        status: 'online',
    });
    try { await client.application.commands.set(buildCommands()); console.log('Comandos registrados'); }
    catch (e) { console.error('Error comandos:', e); }
    const guild = client.guilds.cache.first();
    if (guild) { await guild.members.fetch().catch(() => {}); startPolling(guild); }
});

// ── Bienvenidas ───────────────────────────────────────────────
client.on('guildMemberAdd', async member => {
    try {
        const cfg = await getConfig().catch(() => ({}));
        const canalId = cfg?.canalBienvenidaId || cfg?.canalMercadoId;
        if (!canalId) return;
        const ch = member.guild.channels.cache.get(canalId);
        if (!ch) return;

        const equipos       = await fbList('bot/equipos');
        const totalFichajes = await fbGet('bot/fichajes').then(f => f ? Object.keys(f).length : 0).catch(() => 0);

        const embed = new EmbedBuilder()
            .setColor(0xF0B429)
            .setTitle('👋 ¡Bienvenido a Liga Rushbet!')
            .setDescription(`<@${member.id}> acaba de unirse al servidor.\n¡La liga más competitiva de Discord te espera!`)
            .setThumbnail(member.user.displayAvatarURL({ dynamic: true, size: 256 }))
            .addFields(
                { name: '🏆 Equipos activos',  value: `\`${equipos.length}\``,   inline: true },
                { name: '👥 Jugadores fichados', value: `\`${totalFichajes}\``,   inline: true },
                { name: '📋 ¿Cómo empezar?',    value: 'Espera una oferta de fichaje de algún DT.\nSi eres agente libre podrás recibir ofertas.', inline: false },
                { name: '🌐 Web oficial',         value: '[rushbet-silk.vercel.app](https://rushbet-silk.vercel.app/)', inline: true },
            )
            .setFooter({ text: `Liga Rushbet 2026 · Temporada ${cfg?.temporada || 'T1'}` })
            .setTimestamp();

        await ch.send({ content: `<@${member.id}>`, embeds: [embed] }).catch(() => {});
    } catch (e) { console.error('[bienvenida]', e.message); }
});

// ── Interaction router ────────────────────────────────────────
client.on('interactionCreate', async interaction => {
    try {
        if (interaction.isCommand()) await handleCommand(interaction);
        else if (interaction.isButton()) await handleButton(interaction);
    } catch (err) {
        console.error('Error interaccion:', err);
        const msg = { content: 'Ocurrio un error al procesar la accion.', flags: 64 };
        try { if (interaction.replied || interaction.deferred) await interaction.followUp(msg); else await interaction.reply(msg); }
        catch {}
    }
});

// ═══════════════════════════════════════════════════════════════
//  COMMANDS
// ═══════════════════════════════════════════════════════════════
async function handleCommand(i) {
    const PUBLIC = ['equipos', 'plantilla', 'libre', 'perfil', 'historial', 'web', 'vincular', 'partidos'];
    if (!await safeDefer(i, !PUBLIC.includes(i.commandName))) return;
    const cmd = i.commandName;

    // ── VINCULAR ──────────────────────────────────────────────
    if (cmd === 'vincular') {
        const codigo     = i.options.getString('codigo').trim().toUpperCase();
        const discordId  = i.user.id;
        const discordTag = i.user.tag;
        const pending    = await fbGet(`bot/vinculacion_pendiente/${codigo}`).catch(() => null);
        if (!pending?.uid) return i.editReply({ content: `❌ Código \`${codigo}\` no encontrado o expirado.` });
        const webUid = pending.uid;
        const existing = await fbGet(`bot/cuentas/${discordId}`).catch(() => null);
        if (existing?.webUid && existing.webUid !== webUid)
            return i.editReply({ content: '⚠️ Tu Discord ya está vinculado a otra cuenta web.' });
        await fbSet(`bot/cuentas/${discordId}`, { webUid, discordId, discordTag, fecha: new Date().toISOString() });
        // Solo actualizar discordId y discordTag, sin tocar otros campos del usuario web
        await fbPatch(`usuarios/${webUid}`, { discordId, discordTag });
        await fbDelete(`bot/vinculacion_pendiente/${codigo}`).catch(() => {});
        const embed = new EmbedBuilder().setColor(0x4ADE80).setTitle('✅ Cuenta vinculada correctamente')
            .setDescription(`Tu Discord ha sido vinculado a la cuenta web **${webUid}**.`)
            .addFields({ name: 'Discord', value: discordTag, inline: true }, { name: 'Web UID', value: webUid.substring(0, 8) + '...', inline: true })
            .setFooter({ text: 'Liga Rushbet · Sistema de cuentas' });
        return i.editReply({ embeds: [embed] });
    }

    // ── WEB ───────────────────────────────────────────────────
    if (cmd === 'web') {
        return i.editReply({ embeds: [
            new EmbedBuilder().setColor(0xF0B429).setTitle('🌐 Liga Rushbet — Web Oficial')
                .setURL('https://rushbet-silk.vercel.app/')
                .setDescription('**[rushbet-silk.vercel.app](https://rushbet-silk.vercel.app/)**\n\n📊 Tablas · ⚽ Jornadas · 📈 Estadísticas · 📰 Noticias · 📋 Fichajes · 🏆 Equipos · 💬 Foro')
                .setFooter({ text: 'Liga Rushbet 2026' })
        ]});
    }

    // ── CONFIG ────────────────────────────────────────────────
    if (cmd === 'config') {
        const data = {
            agenteLibreRoleId: i.options.getRole('agente_libre').id,
            jugadorRoleId:     i.options.getRole('jugador').id,
            dtRoleId:          i.options.getRole('dt').id,
            canalMercadoId:    i.options.getChannel('canal_mercado').id,
            canalLogId:        i.options.getChannel('canal_log')?.id         || '',
            canalBienvenidaId: i.options.getChannel('canal_bienvenidas')?.id || '',
            canalAnunciosId:   i.options.getChannel('canal_anuncios')?.id    || '',
            temporada:         i.options.getString('temporada')              || 'T1',
            maxJugadores:      i.options.getInteger('max_jugadores')         || 15,
        };
        await saveConfig(data);
        return i.editReply({ embeds: [
            new EmbedBuilder().setColor(0x00E9F1).setTitle('✅ Configuracion guardada')
                .addFields(
                    { name: 'Canal mercado',     value: `<#${data.canalMercadoId}>`, inline: true },
                    { name: 'Temporada',         value: `\`${data.temporada}\``,      inline: true },
                    { name: 'Max jugadores',     value: `\`${data.maxJugadores}\``,   inline: true },
                    { name: 'Canal bienvenidas', value: data.canalBienvenidaId ? `<#${data.canalBienvenidaId}>` : '`No configurado`', inline: true },
                )
        ]});
    }

    // ── EDITAR CONFIG ─────────────────────────────────────────
    if (cmd === 'editar_config') {
        const updates = {};
        const campos = [
            { key: 'canalMercadoId',    get: () => i.options.getChannel('canal_mercado')?.id },
            { key: 'canalLogId',        get: () => i.options.getChannel('canal_log')?.id },
            { key: 'canalBienvenidaId', get: () => i.options.getChannel('canal_bienvenidas')?.id },
            { key: 'canalAnunciosId',   get: () => i.options.getChannel('canal_anuncios')?.id },
            { key: 'temporada',         get: () => i.options.getString('temporada') },
            { key: 'maxJugadores',      get: () => i.options.getInteger('max_jugadores') },
            { key: 'agenteLibreRoleId', get: () => i.options.getRole('agente_libre')?.id },
            { key: 'jugadorRoleId',     get: () => i.options.getRole('jugador')?.id },
            { key: 'dtRoleId',          get: () => i.options.getRole('dt')?.id },
        ];
        const changed = [];
        for (const c of campos) { const v = c.get(); if (v != null) { updates[c.key] = v; changed.push(c.key); } }
        if (!changed.length) return i.editReply({ content: '⚠️ No especificaste ningún campo para editar.' });
        await fbPatch('bot/config', updates);
        return i.editReply({ embeds: [
            new EmbedBuilder().setColor(0x00E9F1).setTitle('✅ Configuración actualizada')
                .setDescription(`Se actualizaron **${changed.length}** campo(s) sin modificar el resto.`)
                .addFields(...changed.slice(0, 8).map(k => {
                    const v = updates[k];
                    const d = k.startsWith('canal') ? `<#${v}>` : k.includes('Role') || k.startsWith('tag') ? `<@&${v}>` : `\`${v}\``;
                    return { name: k, value: d, inline: true };
                }))
                .setFooter({ text: 'Usa /config para reescribir toda la configuración' })
        ]});
    }

    // ── CREAR EQUIPO ──────────────────────────────────────────
    if (cmd === 'crear_equipo') {
        const role  = i.options.getRole('rol');
        const abrev = i.options.getString('abreviacion').toUpperCase().replace(/[^A-Z0-9]/g, '').substring(0, 4);
        const logo  = i.options.getString('logo') || '';
        const canal = i.options.getChannel('canal');
        if (!/^[A-Z0-9]{2,4}$/.test(abrev)) return i.editReply({ content: 'La abreviacion debe tener 2-4 caracteres.' });
        if (await getEquipo(role.id)) return i.editReply({ content: 'Este rol ya tiene un equipo registrado.' });
        const todos = await getAllEquipos();
        if (todos.find(e => e.abrev === abrev)) return i.editReply({ content: `La abreviacion \`${abrev}\` ya esta en uso.` });
        await saveEquipo(role.id, { abrev, logo, canalId: canal?.id || '', canalNombre: canal?.name || '', nombre: role.name, roleId: role.id });
        const embed = new EmbedBuilder().setColor(0x00E9F1).setTitle('Equipo registrado')
            .addFields({ name: 'Rol', value: `<@&${role.id}>`, inline: true }, { name: 'Abreviacion', value: `\`${abrev}\``, inline: true });
        if (logo) embed.setThumbnail(logo);
        return i.editReply({ embeds: [embed] });
    }

    // ── EDITAR EQUIPO ─────────────────────────────────────────
    if (cmd === 'editar_equipo') {
        const role   = i.options.getRole('equipo');
        const equipo = await getEquipo(role.id);
        if (!equipo) return i.editReply({ content: 'Equipo no encontrado.' });
        let abrev = equipo.abrev;
        const rawA = i.options.getString('abreviacion');
        if (rawA) {
            abrev = rawA.toUpperCase().replace(/[^A-Z0-9]/g, '').substring(0, 4);
            if (!/^[A-Z0-9]{2,4}$/.test(abrev)) return i.editReply({ content: 'Abreviacion invalida.' });
        }
        const newCanal = i.options.getChannel('canal');
        await saveEquipo(role.id, {
            abrev, logo: i.options.getString('logo') || equipo.logo || '',
            canalId: newCanal?.id || equipo.canalId || '',
            canalNombre: newCanal?.name || equipo.canalNombre || '',
            nombre: equipo.nombre || role.name, roleId: role.id
        });
        return i.editReply({ content: `Equipo <@&${role.id}> actualizado. Abrev: \`${abrev}\`` });
    }

    // ── ELIMINAR EQUIPO ───────────────────────────────────────
    if (cmd === 'eliminar_equipo') {
        const role = i.options.getRole('equipo');
        if (!await getEquipo(role.id)) return i.editReply({ content: 'Equipo no encontrado.' });
        await deleteEquipo(role.id);
        await fbDelete(`liga/equipos/${role.id}`).catch(() => {});
        return i.editReply({ content: `Equipo <@&${role.id}> eliminado.` });
    }

    // ── FICHAR ────────────────────────────────────────────────
    if (cmd === 'fichar') {
        const cfg = await getConfig();
        if (!cfg?.dtRoleId) return i.editReply({ content: 'Bot no configurado. Usa /config.' });
        if (!i.member.roles.cache.has(cfg.dtRoleId)) return i.editReply({ content: 'Necesitas el rol de DT.' });
        const equipo = await teamOf(i.guild, i.member);
        if (!equipo) return i.editReply({ content: 'No tienes equipo asignado.' });
        const jugUser   = i.options.getUser('jugador');
        const jugMember = i.guild.members.cache.get(jugUser.id);
        if (!jugMember) return i.editReply({ content: 'Jugador no encontrado.' });
        if (!jugMember.roles.cache.has(cfg.agenteLibreRoleId)) return i.editReply({ content: 'El jugador no es Agente Libre.' });
        const max = cfg.maxJugadores || 15, curr = count(i.guild, equipo.roleId);
        if (curr >= max) return i.editReply({ content: `Plantilla completa (${curr}/${max}).` });
        const ren = await getRenuncia(jugUser.id);
        if (ren) {
            const dias = (Date.now() - new Date(ren.fecha).getTime()) / 86400000;
            const rest = Math.ceil(7 - dias);
            if (rest > 0) return i.editReply({ content: `Jugador bloqueado: **${rest} dia(s)** restantes.` });
            await deleteRenuncia(jugUser.id);
        }
        // Anti-doble fichaje
        const fichajeExistente = await fbGet(`bot/fichajes/${jugUser.id}`).catch(() => null);
        if (fichajeExistente?.equipoRoleId) {
            const eqActual = await getEquipo(fichajeExistente.equipoRoleId);
            return i.editReply({ content: `⚠️ <@${jugUser.id}> ya está fichado por **[${eqActual?.abrev || fichajeExistente.equipoRoleId}]**. Usa /solicitar_traspaso.` });
        }
        const embed = new EmbedBuilder().setColor(0x00E9F1).setTitle('Oferta de fichaje').setDescription(`<@&${equipo.roleId}> quiere incorporarte.`)
            .addFields(
                { name: 'Equipo', value: `<@&${equipo.roleId}>`, inline: true },
                { name: 'DT',     value: `<@${i.member.id}>`, inline: true },
                { name: 'Plantilla', value: `\`${curr}/${max}\``, inline: true }
            );
        if (equipo.logo) embed.setThumbnail(equipo.logo);
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`fichar:aceptar:${jugUser.id}:${equipo.roleId}`).setLabel('Aceptar').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`fichar:rechazar:${jugUser.id}:${equipo.roleId}`).setLabel('Rechazar').setStyle(ButtonStyle.Danger),
        );
        const canal = i.guild.channels.cache.get(cfg.canalMercadoId);
        if (!canal) return i.editReply({ content: 'Canal de mercado no configurado.' });
        await canal.send({ content: `<@${jugUser.id}> tienes una oferta de <@&${equipo.roleId}>.`, embeds: [embed], components: [row] });
        return i.editReply({ content: `Oferta enviada a <@${jugUser.id}>.` });
    }

    // ── BAJA ──────────────────────────────────────────────────
    if (cmd === 'baja') {
        const cfg = await getConfig();
        if (!cfg?.dtRoleId) return i.editReply({ content: 'Bot no configurado.' });
        if (!i.member.roles.cache.has(cfg.dtRoleId)) return i.editReply({ content: 'Necesitas el rol de DT.' });
        const equipo = await teamOf(i.guild, i.member);
        if (!equipo) return i.editReply({ content: 'No tienes equipo asignado.' });
        const jugUser = i.options.getUser('jugador'), jugMember = i.guild.members.cache.get(jugUser.id);
        if (!jugMember) return i.editReply({ content: 'Jugador no encontrado.' });
        if (!jugMember.roles.cache.has(equipo.roleId)) return i.editReply({ content: 'El jugador no pertenece a tu equipo.' });
        const motivo = i.options.getString('motivo') || 'Decision del cuerpo tecnico';
        const quitar = [equipo.roleId]; if (cfg.jugadorRoleId) quitar.push(cfg.jugadorRoleId);
        await jugMember.roles.remove(quitar).catch(() => {});
        if (cfg.agenteLibreRoleId) await jugMember.roles.add(cfg.agenteLibreRoleId).catch(() => {});
        await limpiarNick(jugMember);
        await deleteFichaje(jugUser.id);
        await logAction('BAJA', jugUser.id, equipo.roleId, `[${equipo.abrev}] — ${motivo}`, jugUser.tag);
        const cuentaLink = await fbGet(`bot/cuentas/${jugUser.id}`).catch(() => null);
        if (cuentaLink?.webUid) await fbPatch(`usuarios/${cuentaLink.webUid}`, { equipoRoleId: null }).catch(() => {});
        const embed = new EmbedBuilder().setColor(0xE74C3C).setTitle('⛔ Baja oficial')
            .setDescription(`<@${jugUser.id}> ha sido dado de baja de <@&${equipo.roleId}>.`)
            .addFields(
                { name: 'Jugador', value: `<@${jugUser.id}>`, inline: true },
                { name: 'Equipo',  value: `<@&${equipo.roleId}> \`[${equipo.abrev}]\``, inline: true },
                { name: 'Motivo',  value: motivo, inline: false }
            )
            .setFooter({ text: `DT: ${i.user.tag}` });
        if (equipo.logo) embed.setThumbnail(equipo.logo);
        const canal = i.guild.channels.cache.get(cfg.canalMercadoId);
        if (canal) canal.send({ embeds: [embed] }).catch(() => {});
        await sendLog(i.guild, cfg, embed);
        return i.editReply({ content: `✅ <@${jugUser.id}> dado de baja de <@&${equipo.roleId}>.` });
    }

    // ── RENUNCIA ──────────────────────────────────────────────
    if (cmd === 'renuncia') {
        const cfg = await getConfig(), equipo = await teamOf(i.guild, i.member);
        if (!equipo) return i.editReply({ content: 'No perteneces a ningun equipo.' });
        const quitar = [equipo.roleId]; if (cfg?.jugadorRoleId) quitar.push(cfg.jugadorRoleId);
        await i.member.roles.remove(quitar).catch(() => {});
        if (cfg?.agenteLibreRoleId) await i.member.roles.add(cfg.agenteLibreRoleId).catch(() => {});
        await limpiarNick(i.member); await deleteFichaje(i.user.id); await saveRenuncia(i.user.id);
        await logAction('RENUNCIA', i.user.id, equipo.roleId, `Renuncia a [${equipo.abrev}]`, i.user.tag);
        const embed = new EmbedBuilder().setColor(0xF39C12).setTitle('Renuncia')
            .setDescription(`<@${i.user.id}> renuncio a <@&${equipo.roleId}>.`)
            .addFields({ name: 'Bloqueo', value: 'No podras ser fichado durante **7 dias**.' });
        const canal = i.guild.channels.cache.get(cfg?.canalMercadoId); if (canal) canal.send({ embeds: [embed] }).catch(() => {});
        await sendLog(i.guild, cfg, embed);
        return i.editReply({ embeds: [embed] });
    }

    // ── SOLICITAR TRASPASO ────────────────────────────────────
    if (cmd === 'solicitar_traspaso') {
        const cfg = await getConfig();
        if (!cfg?.dtRoleId) return i.editReply({ content: 'Bot no configurado.' });
        if (!i.member.roles.cache.has(cfg.dtRoleId)) return i.editReply({ content: 'Necesitas el rol de DT.' });
        const destino = await teamOf(i.guild, i.member);
        if (!destino) return i.editReply({ content: 'No tienes equipo asignado.' });
        const jugUser = i.options.getUser('jugador'), jugMember = i.guild.members.cache.get(jugUser.id);
        if (!jugMember) return i.editReply({ content: 'Jugador no encontrado.' });
        const origen = await teamOf(i.guild, jugMember);
        if (!origen) return i.editReply({ content: 'El jugador no tiene equipo. Usa /fichar.' });
        if (origen.roleId === destino.roleId) return i.editReply({ content: 'El jugador ya esta en tu equipo.' });
        const max = cfg.maxJugadores || 15, curr = count(i.guild, destino.roleId);
        if (curr >= max) return i.editReply({ content: `Tu plantilla esta completa (${curr}/${max}).` });
        const miembros = i.guild.members.cache.filter(m => m.roles.cache.has(origen.roleId));
        const dtOrigen = miembros.find(m => m.roles.cache.has(cfg.dtRoleId));
        const tid = await saveTraspaso({ jugadorId: jugUser.id, origenId: origen.roleId, destinoId: destino.roleId, dtOrigenId: dtOrigen?.id || '', dtDestId: i.member.id, estado: 'pendiente_dt_origen' });
        const embed = new EmbedBuilder().setColor(0xF39C12).setTitle('Solicitud de traspaso')
            .setDescription(`<@&${destino.roleId}> solicita a <@${jugUser.id}> de <@&${origen.roleId}>.`)
            .addFields({ name: 'ID', value: `\`${tid}\``, inline: true }, { name: 'Plantilla destino', value: `\`${curr}/${max}\``, inline: true });
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`traspaso:dtacepta:${tid}:${jugUser.id}:${origen.roleId}:${destino.roleId}`).setLabel('Autorizar').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`traspaso:dtrechaza:${tid}:${jugUser.id}:${origen.roleId}:${destino.roleId}`).setLabel('Rechazar').setStyle(ButtonStyle.Danger),
        );
        const canal = i.guild.channels.cache.get(cfg.canalMercadoId);
        if (!canal) return i.editReply({ content: 'Canal de mercado no configurado.' });
        await canal.send({ content: dtOrigen ? `<@${dtOrigen.id}> solicitud de traspaso.` : `DT de <@&${origen.roleId}> solicitud de traspaso.`, embeds: [embed], components: [row] });
        return i.editReply({ content: `Solicitud enviada. ID: \`${tid}\`` });
    }

    // ── CANCELAR TRASPASO ─────────────────────────────────────
    if (cmd === 'cancelar_traspaso') {
        const id = i.options.getString('id'), t = await getTraspaso(id);
        if (!t) return i.editReply({ content: `Traspaso \`${id}\` no encontrado.` });
        if (['aceptado', 'rechazado', 'cancelado'].includes(t.estado)) return i.editReply({ content: `Ya en estado \`${t.estado}\`.` });
        await updateTraspaso(id, { estado: 'cancelado' });
        return i.editReply({ content: `Traspaso \`${id}\` cancelado.` });
    }

    // ── PARTIDOS ──────────────────────────────────────────────
    if (cmd === 'partidos') {
        const localRole = i.options.getRole('local');
        const visitRole = i.options.getRole('visitante');
        if (localRole.id === visitRole.id) return i.editReply({ content: '❌ Local y visitante no pueden ser el mismo equipo.' });
        const [localEq, visitEq] = await Promise.all([getEquipo(localRole.id), getEquipo(visitRole.id)]);
        const fecha   = i.options.getString('fecha')   || 'Por confirmar';
        const link    = i.options.getString('link')    || null;
        const jornada = i.options.getString('jornada') || null;
        const makeEmbed = thumb => {
            const e = new EmbedBuilder().setColor(0xF0B429)
                .setTitle('FIXTURE' + (jornada ? ' · ' + jornada : ''))
                .setDescription(`<@&${localRole.id}> **VS** <@&${visitRole.id}>`)
                .addFields(
                    { name: 'Local',     value: localEq?.abrev ? `[${localEq.abrev}]` : localRole.name,  inline: true },
                    { name: 'VS',        value: '⚽',                                                       inline: true },
                    { name: 'Visitante', value: visitEq?.abrev ? `[${visitEq.abrev}]` : visitRole.name,  inline: true },
                    { name: 'Fecha',     value: fecha,                                                      inline: true },
                )
                .setFooter({ text: 'Liga Rushbet 2026 · rushbet-silk.vercel.app' });
            if (link)  e.addFields({ name: 'Link', value: link, inline: true });
            if (thumb) e.setThumbnail(thumb);
            return e;
        };
        const sentTo = [];
        if (localEq?.canalId) {
            const ch = i.guild.channels.cache.get(localEq.canalId);
            if (ch) { await ch.send({ embeds: [makeEmbed(localEq.logo || null)] }).catch(() => {}); sentTo.push(`<#${localEq.canalId}>`); }
        }
        if (visitEq?.canalId && visitEq.canalId !== localEq?.canalId) {
            const ch = i.guild.channels.cache.get(visitEq.canalId);
            if (ch) { await ch.send({ embeds: [makeEmbed(visitEq.logo || null)] }).catch(() => {}); sentTo.push(`<#${visitEq.canalId}>`); }
        }
        return i.editReply({ content: sentTo.length ? '✅ Fixture enviado a: ' + sentTo.join(' y ') : '⚠️ Los equipos no tienen canal asignado.', embeds: [makeEmbed(localEq?.logo || null)] });
    }

    // ── FIXTURE AUTOMÁTICO ────────────────────────────────────
    if (cmd === 'fixture') {
        const cfg             = await getConfig();
        const equipos         = await getAllEquipos();
        if (equipos.length < 2) return i.editReply({ content: '❌ Necesitas al menos 2 equipos registrados.' });
        const partidosPorDia  = i.options.getInteger('partidos_por_dia') || 2;
        const diasRaw         = i.options.getString('dias') || 'Sabado,Domingo';
        const hora            = i.options.getString('hora') || '8PM';
        const jornadaInicio   = i.options.getString('jornada_inicio') || 'J1';
        const canalOpt        = i.options.getChannel('canal_publicar');
        const destCanalId     = canalOpt?.id || cfg?.canalMercadoId;
        const dias            = diasRaw.split(',').map(d => d.trim()).filter(Boolean);

        // Round Robin
        const eqList  = [...equipos];
        if (eqList.length % 2 !== 0) eqList.push(null);
        const total   = eqList.length;
        const rotating = eqList.slice(1);
        const fixed   = eqList[0];
        const allJornadas = [];
        for (let j = 0; j < total - 1; j++) {
            const round   = [fixed, ...rotating];
            const matches = [];
            for (let m = 0; m < total / 2; m++) {
                const a = round[m], b = round[total - 1 - m];
                if (a && b) matches.push(j % 2 === 0 ? [a, b] : [b, a]);
            }
            allJornadas.push(matches);
            rotating.unshift(rotating.pop());
        }

        const jorStartNum  = parseInt(jornadaInicio.replace(/\D/g, '')) || 1;
        // Flatten todos los partidos con su número de jornada
        const allMatches = allJornadas.flatMap((matches, ji) =>
            matches.map(m => ({ jorNum: jorStartNum + ji, match: m }))
        );

        // Agrupar en bloques de N partidos por día
        const embeds = [];
        for (let i2 = 0; i2 < allMatches.length; i2 += partidosPorDia) {
            const bloque    = allMatches.slice(i2, i2 + partidosPorDia);
            const diaIdx    = Math.floor(i2 / partidosPorDia);
            const dia       = dias[diaIdx % dias.length];
            // Agrupar dentro del bloque por jornada
            const porJor    = {};
            bloque.forEach(({ jorNum, match }) => {
                if (!porJor[jorNum]) porJor[jorNum] = [];
                porJor[jorNum].push(match);
            });
            const embed = new EmbedBuilder().setColor(0xF0B429)
                .setTitle(`📅 Día ${diaIdx + 1} — ${dia} · ${hora}`)
                .setFooter({ text: `Liga Rushbet 2026 · Temporada ${cfg?.temporada || 'T1'}` });
            for (const [jorNum, matches] of Object.entries(porJor)) {
                embed.addFields({
                    name: `🏟 Jornada ${jorNum}`,
                    value: matches.map(([l, v]) => `**[${l.abrev || l.nombre}]** <@&${l.roleId}> ⚔️ <@&${v.roleId}> **[${v.abrev || v.nombre}]**`).join('\n'),
                    inline: false
                });
            }
            embeds.push(embed);
        }

        const destino = destCanalId ? i.guild.channels.cache.get(destCanalId) : null;
        if (destino) {
            const header = new EmbedBuilder().setColor(0xF0B429).setTitle('🏆 FIXTURE COMPLETO — Liga Rushbet')
                .setDescription(
                    `**${equipos.length} equipos · ${allJornadas.length} jornadas · ${allMatches.length} partidos**\n` +
                    `📅 Días: **${dias.join(', ')}** · ⏰ Hora: **${hora}** · 📊 **${partidosPorDia}** partidos/día`
                )
                .setFooter({ text: `Temporada ${cfg?.temporada || 'T1'} · rushbet-silk.vercel.app` });
            await destino.send({ embeds: [header] }).catch(() => {});
            for (let k = 0; k < embeds.length; k += 10) {
                await destino.send({ embeds: embeds.slice(k, k + 10) }).catch(() => {});
                if (k + 10 < embeds.length) await new Promise(r => setTimeout(r, 1000));
            }
        }

        return i.editReply({ embeds: [
            new EmbedBuilder().setColor(0x4ADE80).setTitle('✅ Fixture generado')
                .addFields(
                    { name: 'Equipos',  value: `\`${equipos.length}\``,        inline: true },
                    { name: 'Jornadas', value: `\`${allJornadas.length}\``,    inline: true },
                    { name: 'Canal',    value: destino ? `<#${destino.id}>` : '`Sin canal`', inline: true },
                    { name: 'Días',     value: `\`${dias.join(', ')}\``,       inline: true },
                    { name: 'Hora',     value: `\`${hora}\``,                   inline: true },
                    { name: 'Por día',  value: `\`${partidosPorDia}\``,         inline: true },
                )
        ]});
    }

    // ── EQUIPOS ───────────────────────────────────────────────
    if (cmd === 'equipos') {
        await i.guild.members.fetch().catch(() => {});
        const equipos = await getAllEquipos();
        if (!equipos.length) return i.editReply({ content: 'No hay equipos registrados.' });
        const cfg = await getConfig(), max = cfg?.maxJugadores || 23;
        const embed = new EmbedBuilder().setColor(0x9B59B6).setTitle('🏆 Equipos — Liga Rushbet')
            .setFooter({ text: `${equipos.length} equipos · Temporada ${cfg?.temporada || 'T1'}` });
        const lines = equipos.map(e => {
            const cnt    = count(i.guild, e.roleId);
            const filled = Math.min(Math.round(cnt / max * 8), 8);
            return `**[${e.abrev}]** <@&${e.roleId}>\n\`${'█'.repeat(filled)}${'░'.repeat(8 - filled)}\` **${cnt}/${max}**`;
        });
        for (let s = 0; s < lines.length; s += 6) {
            embed.addFields({ name: s === 0 ? 'Plantillas' : '\u200b', value: lines.slice(s, s + 6).join('\n\n'), inline: false });
        }
        return i.editReply({ embeds: [embed] });
    }

    // ── PLANTILLA ─────────────────────────────────────────────
    if (cmd === 'plantilla') {
        await i.guild.members.fetch().catch(() => {});
        const cfg     = await getConfig(), roleOpt = i.options.getRole('equipo');
        let equipo    = roleOpt ? await getEquipo(roleOpt.id) : await teamOf(i.guild, i.member);
        if (!equipo) return i.editReply({ content: roleOpt ? 'Equipo no encontrado.' : 'No tienes equipo asignado.' });
        const todos   = i.guild.members.cache.filter(m => m.roles.cache.has(equipo.roleId) && !m.user.bot);
        const dt      = cfg ? todos.find(m => m.roles.cache.has(cfg.dtRoleId)) : null;
        const jugs    = cfg ? todos.filter(m => !m.roles.cache.has(cfg.dtRoleId)) : todos;
        const max     = cfg?.maxJugadores || 15;
        const embed   = new EmbedBuilder().setColor(0x00E9F1).setTitle(`[${equipo.abrev}] Plantilla`)
            .addFields(
                { name: 'Rol',   value: `<@&${equipo.roleId}>`, inline: true },
                { name: 'DT',    value: dt ? `<@${dt.id}>` : 'Sin DT', inline: true },
                { name: 'Total', value: `\`${jugs.size}/${max}\``, inline: true },
                { name: `Jugadores (${jugs.size})`, value: jugs.size > 0 ? [...jugs.values()].map(m => `<@${m.id}>`).join('\n') : 'Sin jugadores', inline: false }
            );
        if (equipo.logo) embed.setThumbnail(equipo.logo);
        return i.editReply({ embeds: [embed] });
    }

    // ── LIBRE ─────────────────────────────────────────────────
    if (cmd === 'libre') {
        const cfg = await getConfig();
        if (!cfg?.agenteLibreRoleId) return i.editReply({ content: 'Bot no configurado.' });
        await i.guild.members.fetch().catch(() => {});
        const equipos = await getAllEquipos(), eqSet = new Set(equipos.map(e => e.roleId));
        const libres  = i.guild.members.cache.filter(m => m.roles.cache.has(cfg.agenteLibreRoleId) && ![...m.roles.cache.keys()].some(id => eqSet.has(id)) && !m.user.bot);
        const renuncias = await fbList('bot/renuncias');
        const bloqSet   = new Set(renuncias.filter(r => (Date.now() - new Date(r.fecha).getTime()) / 86400000 < 7).map(r => r.id));
        const embed = new EmbedBuilder().setColor(0x2ECC71).setTitle(`Agentes libres — ${libres.size}`);
        const disp = [], bloq = [];
        for (const [, m] of libres) bloqSet.has(m.id) ? bloq.push(`<@${m.id}>`) : disp.push(`<@${m.id}>`);
        if (disp.length) embed.addFields({ name: 'Disponibles', value: disp.slice(0, 30).join('\n'), inline: true });
        if (bloq.length) embed.addFields({ name: 'Bloqueados (7d)', value: bloq.slice(0, 15).join('\n'), inline: true });
        return i.editReply({ embeds: [embed] });
    }

    // ── PERFIL ────────────────────────────────────────────────
    if (cmd === 'perfil') {
        const user   = i.options.getUser('jugador') || i.user;
        const member = i.guild.members.cache.get(user.id);
        const [stats, equipo, cuentaLink, fichaje] = await Promise.all([
            getStats(user.id),
            member ? teamOf(i.guild, member) : null,
            fbGet(`bot/cuentas/${user.id}`).catch(() => null),
            fbGet(`bot/fichajes/${user.id}`).catch(() => null),
        ]);
        let webUser = null;
        if (cuentaLink?.webUid) webUser = await fbGet(`usuarios/${cuentaLink.webUid}`).catch(() => null);
        const discordTag = fichaje?.discordTag || user.tag;
        const [goleadores, asistencias, cleansheets, tarjetas] = await Promise.all([
            fbGet('liga/goleadores').catch(() => null), fbGet('liga/asistencias').catch(() => null),
            fbGet('liga/cleansheets').catch(() => null), fbGet('liga/tarjetas').catch(() => null),
        ]);
        const findLiga = (data, key) => {
            if (!data) return 0;
            const e = Object.values(data).find(x => x.discordId === user.id || x.discordTag === discordTag);
            return e?.[key] || 0;
        };
        const goles = stats.goles || findLiga(goleadores, 'goles');
        const asist = stats.asistencias || findLiga(asistencias, 'asistencias');
        const cs    = stats.cs || findLiga(cleansheets, 'cleansheets');
        let amarillas = 0, rojas = 0;
        if (tarjetas) Object.values(tarjetas).forEach(t => {
            if (t.discordId === user.id || t.discordTag === discordTag) { if (t.tipo === 'yellow') amarillas++; else if (t.tipo === 'red') rojas++; }
        });
        return i.editReply({ embeds: [
            new EmbedBuilder().setColor(0xF0B429).setTitle(`👤 ${webUser?.nombre || user.username}`)
                .setThumbnail(user.displayAvatarURL({ dynamic: true, size: 256 }))
                .setDescription(`**Equipo:** ${equipo ? `<@&${equipo.roleId}>` : '`Agente Libre`'}\n${cuentaLink ? '🔗 Cuenta web vinculada' : '⚠️ Sin cuenta web · usa `/vincular`'}`)
                .addFields(
                    { name: '⚽ Goles',       value: `\`${goles}\``,           inline: true },
                    { name: '🎯 Asistencias', value: `\`${asist}\``,           inline: true },
                    { name: '🧤 CS',          value: `\`${cs}\``,               inline: true },
                    { name: '🏆 MVPs',        value: `\`${stats.mvps || 0}\``, inline: true },
                    { name: '📅 Partidos',    value: `\`${stats.partidos || 0}\``, inline: true },
                    { name: '🟨 Amarillas',   value: `\`${amarillas}\``,        inline: true },
                    { name: '🟥 Rojas',       value: `\`${rojas}\``,            inline: true },
                )
                .setFooter({ text: 'Liga Rushbet 2026 · rushbet-silk.vercel.app' })
        ]});
    }

    // ── HISTORIAL ─────────────────────────────────────────────
    if (cmd === 'historial') {
        const user  = i.options.getUser('jugador');
        const hist  = await fbList('bot/historial'), trasps = await fbList('bot/traspasos');
        const embed = new EmbedBuilder().setColor(0x00E9F1).setTitle(user ? `Historial de ${user.username}` : 'Historial de mercado');
        const fH = user ? hist.filter(h => h.jugadorId === user.id) : hist;
        const fT = user ? trasps.filter(t => t.jugadorId === user.id) : trasps;
        const recH = fH.slice(-10).reverse();
        if (recH.length) embed.addFields({ name: 'Acciones', value: recH.map(h => `**${h.tipo}** · <@${h.jugadorId}> · ${fmtDate(h.fecha)}\n${h.desc || ''}`).join('\n─\n').slice(0, 1024), inline: false });
        const recT = fT.slice(-5).reverse();
        if (recT.length) embed.addFields({ name: 'Traspasos', value: recT.map(t => `${{ aceptado: '✓', rechazado: '✗', cancelado: '⊘' }[t.estado] || '…'} <@${t.jugadorId}> <@&${t.origenId}> → <@&${t.destinoId}> · ${fmtDate(t.fecha)}`).join('\n'), inline: false });
        if (!recH.length && !recT.length) return i.editReply({ content: 'Sin historial.' });
        return i.editReply({ embeds: [embed] });
    }
}

// ═══════════════════════════════════════════════════════════════
//  BUTTONS
// ═══════════════════════════════════════════════════════════════
async function handleButton(i) {
    // ── FICHAR ────────────────────────────────────────────────
    if (i.customId.startsWith('fichar:')) {
        const [, action, jugadorId, equipoRoleId] = i.customId.split(':');
        if (i.user.id !== jugadorId) return i.reply({ content: 'Solo el jugador destinatario puede responder.', flags: 64 });
        await i.deferUpdate();
        const [cfg, equipo] = await Promise.all([getConfig(), getEquipo(equipoRoleId)]);
        const jug = i.guild.members.cache.get(jugadorId);
        if (!jug) return i.editReply({ content: 'No se encontro al jugador.', components: [], embeds: [] });

        if (action === 'aceptar') {
            const max = cfg?.maxJugadores || 15, curr = count(i.guild, equipoRoleId);
            if (curr >= max) return i.editReply({ content: `El equipo esta completo (${curr}/${max}).`, components: [], embeds: [] });
            // Anti-doble
            const fichajeExistente = await fbGet(`bot/fichajes/${jugadorId}`).catch(() => null);
            if (fichajeExistente?.equipoRoleId && fichajeExistente.equipoRoleId !== equipoRoleId)
                return i.editReply({ content: '⚠️ El jugador ya fue fichado por otro equipo.', components: [], embeds: [] });
            if (cfg?.agenteLibreRoleId) await jug.roles.remove(cfg.agenteLibreRoleId).catch(() => {});
            const add = [equipoRoleId]; if (cfg?.jugadorRoleId) add.push(cfg.jugadorRoleId);
            await jug.roles.add(add).catch(() => {});
            const freshMember = await i.guild.members.fetch(jugadorId).catch(() => jug);
            const esDT = cfg?.dtRoleId ? freshMember.roles.cache.has(cfg.dtRoleId) : false;
            if (equipo?.abrev) await ponerNick(freshMember, equipo.abrev);
            await saveFichaje(jugadorId, { equipoRoleId, discordId: jugadorId, discordTag: jug.user.tag, esDT, fecha: new Date().toISOString() });
            await getStats(jugadorId);
            await logAction('FICHAJE', jugadorId, equipoRoleId, `Fichado por [${equipo?.abrev || equipoRoleId}]`, jug.user.tag);
            const cuentaLink = await fbGet(`bot/cuentas/${jugadorId}`).catch(() => null);
            if (cuentaLink?.webUid) await fbPatch(`usuarios/${cuentaLink.webUid}`, { equipoRoleId }).catch(() => {});
            const embed = new EmbedBuilder().setColor(0x2ECC71).setTitle('✅ Fichaje confirmado')
                .setDescription(`<@${jugadorId}> es nuevo miembro de <@&${equipoRoleId}>.`)
                .addFields({ name: 'Jugador', value: `<@${jugadorId}>`, inline: true }, { name: 'Equipo', value: `<@&${equipoRoleId}>`, inline: true }, { name: 'Plantilla', value: `\`${curr + 1}/${max}\``, inline: true })
                .setTimestamp();
            if (equipo?.logo) embed.setThumbnail(equipo.logo);
            await i.editReply({ embeds: [embed], components: [] });
            sendLog(i.guild, cfg, embed).catch(() => {});
            return;
        }
        if (action === 'rechazar') {
            return i.editReply({ embeds: [new EmbedBuilder().setColor(0xE74C3C).setTitle('❌ Oferta rechazada').setDescription(`<@${jugadorId}> rechazó la oferta de <@&${equipoRoleId}>.`)], components: [] });
        }
    }

    // ── TRASPASO ──────────────────────────────────────────────
    if (i.customId.startsWith('traspaso:')) {
        const [, step, tid, jugadorId, origenId, destinoId] = i.customId.split(':');
        if ((step === 'jugacepta' || step === 'jugrechaza') && i.user.id !== jugadorId)
            return i.reply({ content: 'Solo el jugador puede responder.', flags: 64 });
        await i.deferUpdate();

        if (step === 'dtacepta' || step === 'dtrechaza') {
            const [traspaso, cfg] = await Promise.all([getTraspaso(tid), getConfig()]);
            if (!traspaso || traspaso.estado !== 'pendiente_dt_origen')
                return i.editReply({ content: 'Solicitud ya respondida.', components: [], embeds: [] });
            const esDT = i.member.roles.cache.has(origenId) && cfg?.dtRoleId && i.member.roles.cache.has(cfg.dtRoleId);
            if (!esDT && !i.member.permissions.has(PermissionFlagsBits.Administrator))
                return i.editReply({ content: 'Solo el DT del equipo cedente puede responder.', components: [], embeds: [] });
            if (step === 'dtrechaza') {
                await updateTraspaso(tid, { estado: 'rechazado' });
                return i.editReply({ embeds: [new EmbedBuilder().setColor(0xE74C3C).setTitle('❌ Traspaso rechazado').setDescription(`<@&${origenId}> rechazó la cesión.`)], components: [] });
            }
            await updateTraspaso(tid, { estado: 'pendiente_jugador' });
            const embed = new EmbedBuilder().setColor(0xF39C12).setTitle('⚖️ Tu decisión — Traspaso')
                .setDescription(`<@&${origenId}> autorizó tu salida. ¿Aceptas fichar por <@&${destinoId}>?`)
                .addFields({ name: 'Sales de', value: `<@&${origenId}>`, inline: true }, { name: 'Llegas a', value: `<@&${destinoId}>`, inline: true });
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`traspaso:jugacepta:${tid}:${jugadorId}:${origenId}:${destinoId}`).setLabel('Aceptar traspaso').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId(`traspaso:jugrechaza:${tid}:${jugadorId}:${origenId}:${destinoId}`).setLabel('Rechazar').setStyle(ButtonStyle.Danger),
            );
            return i.editReply({ embeds: [embed], components: [row] });
        }

        if (step === 'jugacepta' || step === 'jugrechaza') {
            const [traspaso, cfg] = await Promise.all([getTraspaso(tid), getConfig()]);
            if (!traspaso || traspaso.estado !== 'pendiente_jugador')
                return i.editReply({ content: 'Solicitud ya respondida.', components: [], embeds: [] });
            if (step === 'jugrechaza') {
                await updateTraspaso(tid, { estado: 'rechazado' });
                return i.editReply({ embeds: [new EmbedBuilder().setColor(0xE74C3C).setTitle('❌ Traspaso rechazado').setDescription(`<@${jugadorId}> rechazó el traspaso.`)], components: [] });
            }
            const max = cfg?.maxJugadores || 15, curr = count(i.guild, destinoId);
            if (curr >= max) { await updateTraspaso(tid, { estado: 'cancelado' }); return i.editReply({ content: 'Equipo destino completo.', components: [], embeds: [] }); }
            const jug = await i.guild.members.fetch(jugadorId).catch(() => null);
            if (jug) {
                const quitar = [origenId]; if (cfg?.jugadorRoleId) quitar.push(cfg.jugadorRoleId);
                await jug.roles.remove(quitar).catch(() => {});
                const agregar = [destinoId]; if (cfg?.jugadorRoleId) agregar.push(cfg.jugadorRoleId);
                await jug.roles.add(agregar).catch(() => {});
                const eqD = await getEquipo(destinoId); if (eqD?.abrev) await ponerNick(jug, eqD.abrev);
            }
            const freshJug = await i.guild.members.fetch(jugadorId).catch(() => jug);
            const esDT = cfg?.dtRoleId && freshJug ? freshJug.roles.cache.has(cfg.dtRoleId) : false;
            await deleteFichaje(jugadorId);
            await saveFichaje(jugadorId, { equipoRoleId: destinoId, discordId: jugadorId, discordTag: freshJug?.user?.tag || '', esDT, fecha: new Date().toISOString() });
            await updateTraspaso(tid, { estado: 'aceptado' });
            await deleteRenuncia(jugadorId);
            await logAction('TRASPASO', jugadorId, destinoId, `De <@&${origenId}> a <@&${destinoId}>`, freshJug?.user?.tag || '');
            const cuentaLink = await fbGet(`bot/cuentas/${jugadorId}`).catch(() => null);
            if (cuentaLink?.webUid) await fbPatch(`usuarios/${cuentaLink.webUid}`, { equipoRoleId: destinoId }).catch(() => {});
            const embed = new EmbedBuilder().setColor(0x2ECC71).setTitle('✅ Traspaso completado')
                .setDescription(`<@${jugadorId}> traspasado a <@&${destinoId}>.`)
                .addFields({ name: 'Jugador', value: `<@${jugadorId}>`, inline: true }, { name: 'Nuevo equipo', value: `<@&${destinoId}>`, inline: true }, { name: 'Plantilla', value: `\`${curr + 1}/${max}\``, inline: true })
                .setTimestamp();
            await i.editReply({ embeds: [embed], components: [] });
            sendLog(i.guild, cfg, embed).catch(() => {});
            const mrc = cfg?.canalMercadoId ? i.guild.channels.cache.get(cfg.canalMercadoId) : null;
            if (mrc) mrc.send({ embeds: [embed] }).catch(() => {});
        }
    }
}

client.login(process.env.DISCORD_TOKEN);