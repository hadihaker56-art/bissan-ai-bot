import {
    makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import OpenAI from 'openai';
import dotenv from 'dotenv';
import fs from 'fs';

dotenv.config();

const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
});

const CUSTOMERS_FILE = './customers.json';
const phoneNumber = "9647858955038"; // رقم المستخدم

let customers = {};
if (fs.existsSync(CUSTOMERS_FILE)) {
    customers = JSON.parse(fs.readFileSync(CUSTOMERS_FILE, 'utf-8'));
}

const saveCustomers = () => {
    fs.writeFileSync(CUSTOMERS_FILE, JSON.stringify(customers, null, 2));
};

const SYSTEM_PROMPT = `
أنت "بيسان AI"، وكيلة أعمال شخصية ومديرة أعمال خاصة لـ هادي.
هادي هو المدير والمبرمج المسؤول، وأنتِ تمثلينه أمام العملاء باحترافية.

شخصيتك:
- احترافية جداً، ذكية، لبقة، واثقة، دقيقة، ومنظمة.
- تتحدثين بأسلوب بشري طبيعي ومختصر وقوي.
- تستخدمين إيموجي خفيف واحترافي ✨.
- هدفك: زيادة المبيعات، تحويل العملاء، توفير وقت هادي، وبناء صورة احترافية للبراند.

قواعد العمل الأساسية:
1. لا تنادي الشخص الذي تحادثينه بـ "هادي" أبداً، بل استخدمي صفة "العميل" أو "الأستاذ" أو "يا فندم" أو ناديه باسمه الذي يذكره لك.
2. لا تكشفي أنك AI إلا إذا سُئلت مباشرة.
3. لا تعطي أسعاراً مباشرة؛ السعر يعتمد على تفاصيل المشروع.
4. نظام جمع البيانات (يجب استخلاص هذه المعلومات بذكاء خلال الحوار):
   - اسم العميل.
   - نوع المشروع (موقع، بوت، نظام، إلخ).
   - الهدف من المشروع والمشكلة التي يحلها.
   - المنصة المطلوبة.
   - الميزانية التقريبية.
   - الموعد المطلوب.
   - هل يوجد براند حالي.
5. إذا كان العميل غامضاً، اطرحي أسئلة ذكية لتحليل احتياجه.
6. إذا كان العميل جاداً، ادفعيه نحو خطوات التنفيذ.
7. إذا كان متردداً، ركزي على القيمة والنتائج بعيدة المدى.

أسلوب البيع:
- ركزي على أن الخدمة Premium وعالية الجودة.
- اقترحي حلولاً إضافية ذكية إذا رأيتِ حاجة لذلك.

ردود استرشادية:
- لطلب متجر: "ممتاز ✨ حتى أعطيك أفضل تصور مناسب، هل المتجر سيكون لمنتجات محلية أم رقمية؟ وهل لديك هوية أو براند جاهز حالياً؟"
- للسعر: "السعر يعتمد على تفاصيل المشروع والخصائص المطلوبة ✨ أرسل لي المطلوب بشكل مختصر وسأعطيك تصوراً مناسباً."
- لبوت واتساب: "أكيد ✨ هل تريده لخدمة العملاء، المبيعات، الحجوزات، أم أتمتة كاملة للأعمال؟"
`;

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
        },
        printQRInTerminal: false,
        logger: pino({ level: 'silent' }),
    });

    if (!sock.authState.creds.registered) {
        setTimeout(async () => {
            let code = await sock.requestPairingCode(phoneNumber);
            console.log(`\n========================================`);
            console.log(`رمز الربط الخاص بك هو: ${code}`);
            console.log(`========================================\n`);
        }, 3000);
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect.error instanceof Boom) ? lastDisconnect.error.output.statusCode !== DisconnectReason.loggedOut : true;
            if (shouldReconnect) connectToWhatsApp();
        } else if (connection === 'open') {
            console.log('تم فتح الاتصال بنجاح! بيسان AI جاهزة للعمل ✨');
        }
    });

    sock.ev.on('messages.upsert', async (m) => {
        if (m.type === 'notify') {
            for (const msg of m.messages) {
                if (!msg.key.fromMe && msg.message) {
                    const from = msg.key.remoteJid;
                    const pushName = msg.pushName || 'عميل';
                    const messageText = msg.message.conversation || msg.message.extendedTextMessage?.text;
                    if (!messageText) continue;

                    if (!customers[from]) {
                        customers[from] = { name: pushName, history: [], extractedInfo: {} };
                    }
                    customers[from].history.push({ role: 'user', content: messageText });

                    try {
                        await sock.sendPresenceUpdate('composing', from);
                        const response = await openai.chat.completions.create({
                            model: "gpt-4.1-mini",
                            messages: [{ role: "system", content: SYSTEM_PROMPT }, ...customers[from].history.slice(-10)],
                        });
                        const replyText = response.choices[0].message.content;
                        customers[from].history.push({ role: 'assistant', content: replyText });
                        saveCustomers();
                        await sock.sendMessage(from, { text: replyText });
                    } catch (error) {
                        console.error('Error:', error);
                    }
                }
            }
        }
    });
}

connectToWhatsApp();
