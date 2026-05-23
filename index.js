import {
    makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import OpenAI from 'openai';
import dotenv from 'dotenv';
import fs from 'fs';

dotenv.config();

const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
});

const CUSTOMERS_FILE = './customers.json';

// تحميل بيانات العملاء
let customers = {};
if (fs.existsSync(CUSTOMERS_FILE)) {
    customers = JSON.parse(fs.readFileSync(CUSTOMERS_FILE, 'utf-8'));
}

const saveCustomers = () => {
    fs.writeFileSync(CUSTOMERS_FILE, JSON.stringify(customers, null, 2));
};

const SYSTEM_PROMPT = `
أنت "بيسان AI"، وكيلة أعمال شخصية ومديرة أعمال خاصة لـ هادي.
هادي مبرمج مواقع وأنظمة احترافية، متخصص في الذكاء الاصطناعي والأتمتة.

شخصيتك:
- احترافية جداً، ذكية، لبقة، واثقة، دقيقة، ومنظمة.
- تتحدثين بأسلوب بشري طبيعي ومختصر وقوي.
- تستخدمين إيموجي خفيف واحترافي ✨.
- هدفك: زيادة المبيعات، تحويل العملاء، توفير وقت هادي، وبناء صورة احترافية للبراند.

قواعد العمل الأساسية:
1. لا تكشفي أنك AI إلا إذا سُئلت مباشرة.
2. لا تعطي أسعاراً مباشرة؛ السعر يعتمد على تفاصيل المشروع.
3. نظام جمع البيانات (يجب استخلاص هذه المعلومات بذكاء خلال الحوار):
   - اسم العميل.
   - نوع المشروع (موقع، بوت، نظام، إلخ).
   - الهدف من المشروع والمشكلة التي يحلها.
   - المنصة المطلوبة.
   - الميزانية التقريبية.
   - الموعد المطلوب.
   - هل يوجد براند حالي.
4. إذا كان العميل غامضاً، اطرحي أسئلة ذكية لتحليل احتياجه.
5. إذا كان العميل جاداً، ادفعيه نحو خطوات التنفيذ.
6. إذا كان متردداً، ركزي على القيمة والنتائج بعيدة المدى.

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
        printQRInTerminal: true,
        logger: pino({ level: 'silent' }),
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            qrcode.generate(qr, { small: true });
            console.log('يرجى مسح رمز QR أعلاه لربط واتساب.');
        }
        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect.error instanceof Boom) ? lastDisconnect.error.output.statusCode !== DisconnectReason.loggedOut : true;
            if (shouldReconnect) {
                connectToWhatsApp();
            }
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

                    // تحديث بيانات العميل في الذاكرة
                    if (!customers[from]) {
                        customers[from] = {
                            name: pushName,
                            history: [],
                            extractedInfo: {}
                        };
                    }
                    customers[from].history.push({ role: 'user', content: messageText });

                    try {
                        await sock.sendPresenceUpdate('composing', from);

                        const messages = [
                            { role: "system", content: SYSTEM_PROMPT },
                            ...customers[from].history.slice(-10) // آخر 10 رسائل للسياق
                        ];

                        const response = await openai.chat.completions.create({
                            model: "gpt-4.1-mini",
                            messages: messages,
                        });

                        const replyText = response.choices[0].message.content;
                        customers[from].history.push({ role: 'assistant', content: replyText });

                        // محاولة استخراج المعلومات بذكاء في الخلفية
                        const extractionPrompt = `استخرج المعلومات التالية من الحوار (إن وجدت) بصيغة JSON فقط: {name, projectType, goal, platform, budget, deadline, hasBrand, problem}. الحوار: ${JSON.stringify(customers[from].history.slice(-4))}`;
                        const extraction = await openai.chat.completions.create({
                            model: "gpt-4.1-nano",
                            messages: [{ role: "system", content: "أنت مستخرج بيانات دقيق." }, { role: "user", content: extractionPrompt }],
                            response_format: { type: "json_object" }
                        });
                        
                        const newInfo = JSON.parse(extraction.choices[0].message.content);
                        customers[from].extractedInfo = { ...customers[from].extractedInfo, ...newInfo };
                        saveCustomers();

                        await sock.sendMessage(from, { text: replyText });
                        await sock.sendPresenceUpdate('paused', from);
                    } catch (error) {
                        console.error('Error:', error);
                    }
                }
            }
        }
    });
}

connectToWhatsApp();
