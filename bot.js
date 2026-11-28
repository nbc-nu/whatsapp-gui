const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const SENHA_ADMIN = 'turbowarp123';
let ultimoQr = null;
let conectado = false;
let sock = null;
let menusGlobais = {};
let ultimoEnvio = 0; // Trava anti-spam para proteger seu celular

async function iniciarWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('/tmp/sessao_wa');

    sock = makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            ultimoQr = qr;
            conectado = false;
        }
        if (connection === 'open') {
            conectado = true;
            ultimoQr = null;
            console.log('✅ Bot conectado!');
        }
        if (connection === 'close') {
            conectado = false;
            const deveReconectar = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (deveReconectar) iniciarWhatsApp();
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg || !msg.message || msg.key.fromMe) return;

        const texto = (msg.message.conversation || msg.message.extendedTextMessage?.text || '').trim().toLowerCase();
        if (menusGlobais[texto]) {
            await sock.sendMessage(msg.key.remoteJid, { text: menusGlobais[texto] });
        }
    });
}

app.get('/qrcode', async (req, res) => {
    if (req.query.senha !== SENHA_ADMIN) return res.status(403).send('Senha incorreta.');
    if (conectado) return res.send('<h1>✅ Bot conectado ao WhatsApp!</h1>');
    if (!ultimoQr) return res.send('<h1>⏳ Gerando QR Code... Atualize em 3 segundos.</h1>');

    const img = await QRCode.toDataURL(ultimoQr);
    res.send(`<div style="text-align:center;margin-top:40px;"><img src="${img}" width="300"/></div>`);
});

app.post('/enviar', async (req, res) => {
    if (!conectado || !sock) return res.status(503).json({ erro: 'Bot desconectado' });

    // Protege seu celular: só permite 1 envio a cada 10 segundos
    const agora = Date.now();
    if (agora - ultimoEnvio < 10000) {
        return res.status(429).json({ erro: 'Aguarde 10 segundos entre envios' });
    }
    ultimoEnvio = agora;

    const { to, menuId, todosMenus } = req.body;
    try {
        if (todosMenus) menusGlobais = { ...menusGlobais, ...todosMenus };

        const textoInicial = menusGlobais[String(menuId).toLowerCase()];
        if (!textoInicial) return res.status(400).json({ erro: 'Menu não encontrado' });

        // Corrige o 9º dígito para mandar para outros números sem ficar como rascunho
        const numeroLimpo = String(to).replace(/\D/g, '');
        const [resultado] = await sock.onWhatsApp(numeroLimpo);

        if (!resultado || !resultado.exists) {
            return res.status(404).json({ erro: 'Número não encontrado no WhatsApp' });
        }

        await sock.sendMessage(resultado.jid, { text: textoInicial });
        res.json({ status: 'enviado', para: resultado.jid });
    } catch (e) {
        res.status(500).json({ erro: e.message });
    }
});

app.get('/', (req, res) => res.send(conectado ? 'Online ✅' : 'Aguardando QR Code ⏳'));

iniciarWhatsApp();
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Rodando na porta ' + PORT));
