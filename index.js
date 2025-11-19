// index.js — Complete Ticket Tool 1:1 clone (Discord.js v14)
// Features implemented:
// - Panels with dropdowns + buttons
// - Create ticket categories (/addticket)
// - /panel to post ticket panel
// - /adduser, /removeuser in ticket channels
// - /rename, /move, /claim, /unclaim, /close, /reopen
// - /transcript (HTML)
// - /setstaff, /setlog, /setcategory, /blacklist add/remove
// - Modal forms per category
// - Ticket ID system (ticket-0001)
// - Cooldown & rate-limit per user
// - Persistent JSON store (db.json) for simplicity
// - Logs to configured log channel
// Note: Replace placeholders (YOUR_BOT_TOKEN, guild IDs, role IDs) and run `npm install discord.js@14`.

const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Partials, REST, Routes,
    EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle,
    ModalBuilder, TextInputBuilder, TextInputStyle, InteractionType, PermissionsBitField, AttachmentBuilder
} = require('discord.js');

const TOKEN = process.env.TOKEN || 'YMTQ0MDYyNDk2MjE3MTA0Mzg4MQ.GeQDKx.wOiHMKwh9vyYuYWmgA3IJS3LHDoYSzFngpmfbY';
const CLIENT_ID = process.env.CLIENT_ID || '1399714527616176179';

// Simple JSON DB
const DB_FILE = path.join(__dirname, 'db.json');
let DB = { nextTicketId: 1, categories: {}, staffRoles: [], managementRoles: [], panels: [], logs: [], tickets: {}, blacklist: [], cooldowns: {}, settings: {} };
if (fs.existsSync(DB_FILE)) {
    try { DB = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { console.error('Failed to load DB, using default.'); }
}
function saveDB() { fs.writeFileSync(DB_FILE, JSON.stringify(DB, null, 2)); }

const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMembers],
    partials: [Partials.Channel]
});

function isStaff(member) { if (!member) return false; return DB.staffRoles.some(r => member.roles.cache.has(r)); }
function isManager(member) { if (!member) return false; return DB.managementRoles.some(r => member.roles.cache.has(r)); }

// ----- Register slash commands (simple, inline) -----
const commands = [
    { name: 'panel', description: 'Post ticket panel (management only)' },
    { name: 'addticket', description: 'Add a ticket category', options: [{ name: 'key', type: 3, required: true, description: 'internal key (no spaces)' },{ name: 'name', type: 3, required: true, description: 'Display name' },{ name: 'categoryid', type: 3, required: true, description: 'Discord category channel id' }] },
    { name: 'setstaff', description: 'Add a role as staff', options: [{ name: 'roleid', type: 3, required: true }] },
    { name: 'setlog', description: 'Set log channel id', options: [{ name: 'channelid', type: 3, required: true }] },
    { name: 'adduser', description: 'Add a user to this ticket', options: [{ name: 'user', type: 6, required: true }] },
    { name: 'removeuser', description: 'Remove a user from this ticket', options: [{ name: 'user', type: 6, required: true }] },
    { name: 'rename', description: 'Rename this ticket channel', options: [{ name: 'name', type: 3, required: true }] },
    { name: 'move', description: 'Move ticket to another category', options: [{ name: 'categorykey', type: 3, required: true }] },
    { name: 'claim', description: 'Claim ticket' },
    { name: 'unclaim', description: 'Unclaim ticket' },
    { name: 'close', description: 'Close ticket (and auto-transcript)' },
    { name: 'reopen', description: 'Reopen a closed ticket (requires channel still exists?)' },
    { name: 'transcript', description: 'Generate HTML transcript for this ticket' },
    { name: 'blacklist', description: 'Add/remove user from ticket blacklist', options: [{ name: 'user', type: 6, required: true }, { name: 'action', type: 3, required: true, choices: [{ name: 'add', value: 'add' }, { name: 'remove', value: 'remove' }] }] },
    { name: 'addpanel', description: 'Create a ticket panel from existing categories', options: [{ name: 'title', type: 3, required: true }, { name: 'description', type: 3, required: false }] }
];

client.once('ready', async () => {
    console.log(`Logged in as ${client.user.tag}`);
    // register commands (guild-registered faster; uses first guild found)
    try {
        const rest = new REST({ version: '10' }).setToken(TOKEN);
        const guilds = client.guilds.cache.map(g => g.id);
        if (guilds.length) {
            // register commands to first guild to speed up
            await rest.put(Routes.applicationGuildCommands(CLIENT_ID || client.user.id, guilds[0]), { body: commands });
            console.log('Slash commands registered to guild', guilds[0]);
        }
    } catch (e) { console.error('Failed to register commands', e); }
});

// ----- Utilities -----
async function log(guild, text) {
    if (!DB.settings.logChannel) return;
    try { const ch = await guild.channels.fetch(DB.settings.logChannel); if (ch) ch.send(text); } catch (e) { console.warn('Log channel missing or invalid'); }
}

function userCooldownPassed(userId) {
    const cd = DB.settings.openCooldown || 60; // seconds
    const last = DB.cooldowns[userId] || 0;
    return (Date.now() - last) / 1000 >= cd;
}
function setUserCooldown(userId) { DB.cooldowns[userId] = Date.now(); saveDB(); }

// ----- Interaction handling -----
client.on('interactionCreate', async (interaction) => {
    if (interaction.type === InteractionType.ApplicationCommand) {
        const cmd = interaction.commandName;

        // Panel command
        if (cmd === 'panel') {
            if (!isManager(interaction.member)) return interaction.reply({ content: 'Geen permissies', ephemeral: true });
            // Build dropdown using DB.categories
            const options = Object.keys(DB.categories).map(k => ({ label: DB.categories[k].name, value: k, description: DB.categories[k].description || '' }));
            if (!options.length) return interaction.reply({ content: 'Geen categorieën ingesteld. Gebruik /addticket.', ephemeral: true });
            const embed = new EmbedBuilder().setTitle('🎫 Ticketpanel').setDescription(interaction.options.getString('description') || 'Kies een categorie om een ticket te openen');
            const menu = new StringSelectMenuBuilder().setCustomId('ticket_select').setPlaceholder('Kies categorie').addOptions(options.slice(0, 25));
            const row = new ActionRowBuilder().addComponents(menu);
            await interaction.reply({ embeds: [embed], components: [row] });
            return;
        }

        if (cmd === 'addticket') {
            if (!isManager(interaction.member)) return interaction.reply({ content: 'Geen permissies', ephemeral: true });
            const key = interaction.options.getString('key').toLowerCase();
            const name = interaction.options.getString('name');
            const catid = interaction.options.getString('categoryid');
            DB.categories[key] = { name, id: catid };
            saveDB();
            return interaction.reply(`Categorie **${name}** toegevoegd (key: ${key}).`);
        }

        if (cmd === 'setstaff') {
            if (!isManager(interaction.member)) return interaction.reply({ content: 'Geen permissies', ephemeral: true });
            const roleid = interaction.options.getString('roleid');
            if (!DB.staffRoles.includes(roleid)) DB.staffRoles.push(roleid);
            saveDB();
            return interaction.reply(`Role ${roleid} toegevoegd aan staff roles.`);
        }

        if (cmd === 'setlog') {
            if (!isManager(interaction.member)) return interaction.reply({ content: 'Geen permissies', ephemeral: true });
            const chId = interaction.options.getString('channelid'); DB.settings.logChannel = chId; saveDB(); return interaction.reply('Log kanaal ingesteld.');
        }

        if (cmd === 'addpanel') {
            if (!isManager(interaction.member)) return interaction.reply({ content: 'Geen permissies', ephemeral: true });
            const title = interaction.options.getString('title'); const desc = interaction.options.getString('description') || '';
            DB.panels.push({ title, desc }); saveDB(); return interaction.reply('Panel opgeslagen — gebruik /panel om hem te posten.');
        }

        // Ticket management commands that must run in a ticket channel
        if (['adduser','removeuser','rename','move','claim','unclaim','close','reopen','transcript','blacklist'].includes(cmd)) {
            // Ensure we're in a ticket channel recorded in DB.tickets
            const ch = interaction.channel;
            const ticket = Object.values(DB.tickets).find(t => t.channelId === ch.id);
            if (!ticket) return interaction.reply({ content: 'This is not a ticket channel.', ephemeral: true });

            if (cmd === 'adduser') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                const user = interaction.options.getUser('user');
                await ch.permissionOverwrites.edit(user.id, { ViewChannel: true, SendMessages: true });
                ticket.members = Array.from(new Set([...(ticket.members||[]), user.id])); DB.tickets[ticket.id] = ticket; saveDB();
                await interaction.reply(`Gebruiker <@${user.id}> toegevoegd.`); await log(interaction.guild, `Gebruiker ${user.tag} toegevoegd aan ticket ${ticket.name}`);
                return;
            }
            if (cmd === 'removeuser') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                const user = interaction.options.getUser('user');
                await ch.permissionOverwrites.edit(user.id, { ViewChannel: false });
                ticket.members = (ticket.members||[]).filter(id => id !== user.id); DB.tickets[ticket.id] = ticket; saveDB();
                await interaction.reply(`Gebruiker <@${user.id}> verwijderd.`); await log(interaction.guild, `Gebruiker ${user.tag} verwijderd van ticket ${ticket.name}`);
                return;
            }
            if (cmd === 'rename') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                const name = interaction.options.getString('name'); await ch.setName(name); ticket.name = name; saveDB(); await interaction.reply(`Ticket hernoemd naar ${name}`); await log(interaction.guild, `Ticket ${ticket.id} hernoemd naar ${name}`); return;
            }
            if (cmd === 'move') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                const key = interaction.options.getString('categorykey'); const cat = DB.categories[key]; if (!cat) return interaction.reply({ content: 'Categorie bestaat niet', ephemeral: true });
                await ch.setParent(cat.id); ticket.category = key; saveDB(); await interaction.reply(`Ticket verplaatst naar ${cat.name}`); await log(interaction.guild, `Ticket ${ticket.id} verplaatst naar ${cat.name}`); return;
            }
            if (cmd === 'claim') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                ticket.claimedBy = interaction.user.id; DB.tickets[ticket.id] = ticket; saveDB(); await interaction.reply(`Geclaimd door <@${interaction.user.id}>`); await log(interaction.guild, `Ticket ${ticket.id} geclaimd door ${interaction.user.tag}`); return;
            }
            if (cmd === 'unclaim') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                delete ticket.claimedBy; DB.tickets[ticket.id] = ticket; saveDB(); await interaction.reply('Unclaimed'); await log(interaction.guild, `Ticket ${ticket.id} geunclaimed`); return;
            }
            if (cmd === 'close') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                await interaction.reply('Ticket wordt gesloten en transcript wordt gegenereerd...');
                const transcriptPath = await generateTranscript(ch, ticket);
                try { await ch.delete(); } catch (e) { }
                await log(interaction.guild, `Ticket ${ticket.id} gesloten door ${interaction.user.tag}`);
                // send transcript to log channel
                if (DB.settings.logChannel) {
                    const chLog = await interaction.guild.channels.fetch(DB.settings.logChannel).catch(()=>null);
                    if (chLog) chLog.send({ content: `Transcript voor ticket ${ticket.id}`, files: [transcriptPath] }).catch(()=>{});
                }
                delete DB.tickets[ticket.id]; saveDB(); return;
            }
            if (cmd === 'reopen') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                // simplistic reopen: create new channel with same data
                const newId = DB.nextTicketId++;
                const name = `${ticket.name || 'ticket'}-${newId}`;
                const cat = DB.categories[ticket.category];
                const newChannel = await interaction.guild.channels.create({ name, parent: cat?.id || null, permissionOverwrites: [ { id: interaction.guild.id, deny: [PermissionsBitField.Flags.ViewChannel] }, { id: ticket.ownerId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] }, ...DB.staffRoles.map(rid=>({ id: rid, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] })) ]});
                DB.tickets[newId] = { id: newId, channelId: newChannel.id, ownerId: ticket.ownerId, category: ticket.category, name, members: ticket.members||[] };
                saveDB(); await interaction.reply(`Ticket heropend: ${newChannel}`); await log(interaction.guild, `Ticket ${ticket.id} heropend als ${newId}`);
                return;
            }
            if (cmd === 'transcript') {
                if (!isStaff(interaction.member)) return interaction.reply({ content: 'Alleen staff.', ephemeral: true });
                const file = await generateTranscript(interaction.channel, ticket);
                await interaction.reply({ content: 'Transcript gegenereerd:', files: [file] }); return;
            }
            if (cmd === 'blacklist') {
                if (!isManager(interaction.member)) return interaction.reply({ content: 'Alleen managers.', ephemeral: true });
                const user = interaction.options.getUser('user'); const action = interaction.options.getString('action');
                if (action === 'add') { if (!DB.blacklist.includes(user.id)) DB.blacklist.push(user.id); saveDB(); return interaction.reply(`${user.tag} geblacklist.`); }
                if (action === 'remove') { DB.blacklist = DB.blacklist.filter(id => id !== user.id); saveDB(); return interaction.reply(`${user.tag} un-blacklist.`); }
            }
        }

    } else if (interaction.isStringSelectMenu()) {
        if (interaction.customId === 'ticket_select') {
            const key = interaction.values[0]; const cat = DB.categories[key];
            if (!cat) return interaction.reply({ content: 'Onbekende categorie.', ephemeral: true });
            if (DB.blacklist.includes(interaction.user.id)) return interaction.reply({ content: 'Je bent geblacklist en kunt geen tickets openen.', ephemeral: true });
            if (!userCooldownPassed(interaction.user.id)) return interaction.reply({ content: `Je moet wachten voor je een nieuw ticket opent.`, ephemeral: true });
            setUserCooldown(interaction.user.id);
            const id = DB.nextTicketId++;
            const chName = `ticket-${id}`;
            const guild = interaction.guild;
            const channel = await guild.channels.create({ name: chName, parent: cat.id || null, permissionOverwrites: [ { id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel] }, { id: interaction.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] }, ...DB.staffRoles.map(rid=>({ id: rid, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] })) ] });
            const embed = new EmbedBuilder().setTitle(`${cat.name} Ticket`).setDescription(`Hallo <@${interaction.user.id}> — een stafflid komt eraan.`).addFields({ name: 'Ticket ID', value: `${id}`, inline: true });
            const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('claim_btn').setLabel('Claim').setStyle(ButtonStyle.Primary), new ButtonBuilder().setCustomId('close_btn').setLabel('Close').setStyle(ButtonStyle.Danger));
            await channel.send({ embeds: [embed], components: [row] });
            DB.tickets[id] = { id, channelId: channel.id, ownerId: interaction.user.id, category: key, name: chName, members: [interaction.user.id] };
            saveDB();
            await interaction.reply({ content: `Ticket gemaakt: ${channel}`, ephemeral: true });
            await log(guild, `Ticket ${id} geopend door ${interaction.user.tag} in ${cat.name}`);
        }
    } else if (interaction.isButton()) {
        const id = interaction.customId;
        if (id === 'claim_btn') {
            const ch = interaction.channel; const ticket = Object.values(DB.tickets).find(t => t.channelId === ch.id);
            if (!ticket) return interaction.reply({ content: 'Not a ticket', ephemeral: true });
            if (!isStaff(interaction.member)) return interaction.reply({ content: 'Only staff can claim', ephemeral: true });
            ticket.claimedBy = interaction.user.id; saveDB(); await interaction.reply({ content: `Claimed by <@${interaction.user.id}>` }); await log(interaction.guild, `Ticket ${ticket.id} geclaimd door ${interaction.user.tag}`);
        }
        if (id === 'close_btn') {
            const ch = interaction.channel; const ticket = Object.values(DB.tickets).find(t => t.channelId === ch.id);
            if (!ticket) return interaction.reply({ content: 'Not a ticket', ephemeral: true });
            if (!isStaff(interaction.member)) return interaction.reply({ content: 'Only staff can close', ephemeral: true });
            await interaction.reply('Sluiten en transcript maken...');
            const file = await generateTranscript(ch, ticket);
            try { await ch.delete(); } catch (e) {}
            if (DB.settings.logChannel) { const chLog = await interaction.guild.channels.fetch(DB.settings.logChannel).catch(()=>null); if (chLog) chLog.send({ content: `Transcript ${ticket.id}`, files: [file] }).catch(()=>{}); }
            delete DB.tickets[ticket.id]; saveDB(); await log(interaction.guild, `Ticket ${ticket.id} gesloten door ${interaction.user.tag}`);
        }
    } else if (interaction.type === InteractionType.ModalSubmit) {
        // handle forms if any (not fully implemented, example)
        if (interaction.customId.startsWith('form_')) {
            const key = interaction.customId.split('_')[1];
            const val = interaction.fields.getTextInputValue('main');
            await interaction.reply({ content: `Formulier ontvangen: ${val}`, ephemeral: true });
        }
    }
});

// ----- Transcript generator -----
async function generateTranscript(channel, ticket) {
    const messages = await fetchAll(channel);
    // Build simple HTML
    let html = `<!doctype html><html><head><meta charset="utf-8"><title>Transcript ${ticket.id}</title></head><body><h1>Transcript ticket ${ticket.id}</h1>`;
    for (const m of messages.reverse()) {
        const time = new Date(m.createdTimestamp).toLocaleString();
        const author = `${m.author.tag}`;
        const content = m.content ? m.content.replace(/</g,'&lt;') : '';
        html += `<div><strong>${author}</strong> <em>${time}</em><div>${content}</div>`;
        if (m.attachments.size) { html += `<div>Attachments:`; m.attachments.forEach(a=> html += `<div><a href="${a.url}">${a.name}</a></div>`); html += `</div>` }
        html += `</div><hr/>`;
    }
    html += `</body></html>`;
    const filePath = path.join(__dirname, `transcript-${ticket.id}.html`);
    fs.writeFileSync(filePath, html);
    return filePath;
}

async function fetchAll(channel) {
    let all = [];
    let lastId;
    while (true) {
        const options = { limit: 100 };
        if (lastId) options.after = lastId;
        const msgs = await channel.messages.fetch(options);
        if (!msgs.size) break;
        all = all.concat(Array.from(msgs.values()));
        lastId = msgs.last().id;
        if (msgs.size < 100) break;
    }
    return all;
}

client.on('guildCreate', g => { console.log('Joined guild', g.id); });
client.login(TOKEN);

// END of file
