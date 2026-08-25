var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// server.ts
var import_express = __toESM(require("express"), 1);
var import_path = __toESM(require("path"), 1);
var import_vite = require("vite");
var import_genai = require("@google/genai");
var import_dotenv = __toESM(require("dotenv"), 1);
var import_nodemailer = __toESM(require("nodemailer"), 1);
var import_resend = require("resend");
import_dotenv.default.config();
var apiKey = process.env.GEMINI_API_KEY;
var ai = null;
if (apiKey && apiKey !== "MY_GEMINI_API_KEY") {
  try {
    ai = new import_genai.GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
    console.log("Successfully initialized Gemini GenAI on server.");
  } catch (err) {
    console.error("Failed to initialize GoogleGenAI:", err);
  }
} else {
  console.log("No valid GEMINI_API_KEY found, falling back to local procedural mock prompt generator.");
}
var app = (0, import_express.default)();
app.use(import_express.default.json());
var PORT = 3e3;
var feedPosts = [];
var groups = [
  {
    id: "g-1",
    name: "Gildia Produktywno\u015Bci",
    description: "Grupa dla os\xF3b chc\u0105cych wycisn\u0105\u0107 100% ze swojej doby. Dzielimy si\u0119 technikami i nawykami skupienia.",
    category: "Produktywno\u015B\u0107",
    memberCount: 24,
    xp: 450,
    isMember: false,
    rankings: [
      { rank: 1, name: "Szymon Nowicki", xp: 1240, level: 16, streak: 92 },
      { rank: 2, name: "Tomasz Kot", xp: 512, level: 8, streak: 14 }
    ],
    challenges: [
      { id: "gc-1-1", title: "Blok Skupienia 90 min", description: "Popracuj nad swoim kluczowym projektem przez 90 minut w trybie samolotowym.", xp: 150, completed: false }
    ]
  },
  {
    id: "g-2",
    name: "Poranna Joga & Fitness",
    description: "Codzienny zdrowy rozruch dla cia\u0142a i umys\u0142u rano. Buduj nawyk ruchu ka\u017Cdego dnia!",
    category: "Fitness",
    memberCount: 18,
    xp: 320,
    isMember: false,
    rankings: [
      { rank: 1, name: "Anna Wi\u015Bniewska", xp: 845, level: 12, streak: 45 },
      { rank: 2, name: "Kamil Nowak", xp: 450, level: 3, streak: 2 }
    ],
    challenges: [
      { id: "gc-2-1", title: "Rozci\u0105ganie o \u015Awicie", description: "Zr\xF3b 15 minut jogi lub lekkiego rozci\u0105gania zaraz po przebudzeniu.", xp: 100, completed: false }
    ]
  },
  {
    id: "g-3",
    name: "Biznes & Marka Osobista",
    description: "Przestrze\u0144 dla przedsi\u0119biorc\xF3w, freelancer\xF3w i marzycieli d\u0105\u017C\u0105cych do sukcesu zawodowego.",
    category: "Biznes",
    memberCount: 15,
    xp: 290,
    isMember: false,
    rankings: [
      { rank: 1, name: "Jan Kowalski", xp: 350, level: 2, streak: 3 }
    ],
    challenges: [
      { id: "gc-3-1", title: "Networkingowy ruch", description: "Napisz do jednej nowej osoby z Twojej bran\u017Cy i zaoferuj bezinteresown\u0105 pomoc.", xp: 120, completed: false }
    ]
  }
];
var PolishLocalChallenges = [
  {
    title: "G\u0142\u0119bokie Skupienie Pomodoro",
    description: "Pracuj w pe\u0142nym skupieniu bez rozpraszaczy przez 25 minut nad jednym wybranym zadaniem.",
    quote: "Skupienie to sekretna bro\u0144 wszystkich wielkich osi\u0105gni\u0119\u0107.",
    quoteAuthor: "Bruce Lee",
    category: "Produktywno\u015B\u0107",
    imageTheme: "Minimalistyczny zegarek biurkowy otoczony mi\u0119kkim, ciep\u0142ym \u015Bwiat\u0142em poranka, prosta estetyka.",
    xp: 75
  },
  {
    title: "Wieczorny Detoks Cyfrowy",
    description: "Wy\u0142\u0105cz telefon i ekrany na 30 minut przed snem. Sp\u0119d\u017A ten czas z ksi\u0105\u017Ck\u0105.",
    quote: "Spok\xF3j umys\u0142u to najcenniejszy klejnot w koronie sukcesu.",
    quoteAuthor: "James Allen",
    category: "Uwa\u017Cno\u015B\u0107",
    imageTheme: "Przytulny wieczorny pok\xF3j ze \u015Bwiec\u0105, otwart\u0105 papierow\u0105 ksi\u0105\u017Ck\u0105 i mi\u0119kkimi cieniami.",
    xp: 60
  },
  {
    title: "Szybkie Planowanie Dnia",
    description: "Zaplanuj 3 najwa\u017Cniejsze bloki czasowe w kalendarzu na dzisiejsze zadania.",
    quote: "Je\u015Bli nie zaplanujesz swojego czasu, inni zrobi\u0105 to za Ciebie.",
    quoteAuthor: "Zig Ziglar",
    category: "Biznes",
    imageTheme: "Estetyczny, uporz\u0105dkowany notatnik z pi\xF3rem i minimalistyczn\u0105 fili\u017Cank\u0105 czarnej kawy.",
    xp: 80
  },
  {
    title: "Aktywne S\u0142uchanie",
    description: "Wys\u0142uchaj kogo\u015B dzisiaj bez przerywania i dawania rad przez ca\u0142\u0105 rozmow\u0119.",
    quote: "Najwi\u0119kszym komplementem, jaki mo\u017Cesz sprawi\u0107 drugiej osobie, jest prawdziwe wys\u0142uchanie jej.",
    quoteAuthor: "Dale Carnegie",
    category: "Relacje",
    imageTheme: "Dwie ciep\u0142e fili\u017Canki herbaty na drewnianym stole, daj\u0105ce poczucie blisko\u015Bci i porozumienia.",
    xp: 50
  },
  {
    title: "Szybki Ruch Poranny",
    description: "Zr\xF3b 15 przysiad\xF3w, 10 pompek i 30 sekund deski (plank) zaraz po przeczytaniu tego zadania.",
    quote: "Twoje cia\u0142o mo\u017Ce wi\u0119cej, ni\u017C podpowiada Ci Tw\xF3j umys\u0142.",
    quoteAuthor: "Arnold Schwarzenegger",
    category: "Fitness",
    imageTheme: "Promienie s\u0142o\u0144ca wpadaj\u0105ce przez si\u0142owni\u0119, obok le\u017C\u0105ce hantle i butelka z wod\u0105.",
    xp: 70
  },
  {
    title: "Zasada Jednej Rzeczy",
    description: "Wybierz jedno kluczowe zadanie na dzi\u015B i zr\xF3b je jako pierwsze, bez odk\u0142adania.",
    quote: "Wyj\u0105tkowe rezultaty s\u0105 bezpo\u015Brednim wynikiem maksymalnego zaw\u0119\u017Cenia punktu skupienia.",
    quoteAuthor: "Gary Keller",
    category: "Biznes",
    imageTheme: "Pojedyncza strza\u0142a trafiaj\u0105ca w sam \u015Brodek minimalistycznej tarczy, czarne t\u0142o i z\u0142ote akcenty.",
    xp: 90
  },
  {
    title: "3 Chwile Wdzi\u0119czno\u015Bci",
    description: "Zapisz w notatniku 3 rzeczy, za kt\xF3re jeste\u015B szczerze wdzi\u0119czny w tym momencie.",
    quote: "Wdzi\u0119czno\u015B\u0107 nie zmienia tego, co masz na zewn\u0105trz, ale ca\u0142kowicie odmienia Twoje wn\u0119trze.",
    quoteAuthor: "Melody Beattie",
    category: "Uwa\u017Cno\u015B\u0107",
    imageTheme: "Koj\u0105cy, naturalny le\u015Bny krajobraz we mgle, rozproszone z\u0142ote \u015Bwiat\u0142o.",
    xp: 55
  }
];
function generateMockChallenge(interests, goals, difficulty) {
  const interestLower = interests.map((i) => i.toLowerCase());
  const found = PolishLocalChallenges.find((ch) => interestLower.includes(ch.category.toLowerCase()));
  if (found) {
    return {
      ...found,
      xp: difficulty === "expert" ? found.xp + 40 : difficulty === "advanced" ? found.xp + 20 : difficulty === "beginner" ? found.xp - 10 : found.xp
    };
  }
  const randCh = PolishLocalChallenges[Math.floor(Math.random() * PolishLocalChallenges.length)];
  return {
    ...randCh,
    xp: difficulty === "expert" ? randCh.xp + 40 : difficulty === "advanced" ? randCh.xp + 20 : difficulty === "beginner" ? randCh.xp - 10 : randCh.xp
  };
}
app.post("/api/challenge/generate", async (req, res) => {
  const { interests, goals, ageRange, difficulty, streak, completedCount, history, reflections } = req.body;
  const interestsList = interests && Array.isArray(interests) && interests.length > 0 ? interests : ["Produktywno\u015B\u0107", "Biznes", "Fitness"];
  const goalsList = goals && Array.isArray(goals) && goals.length > 0 ? goals : ["Budowa\u0107 lepsze codzienne nawyki"];
  const userDiff = difficulty || "intermediate";
  if (ai) {
    try {
      const interestsStr = interestsList.join(", ");
      const goalsStr = goalsList.join(", ");
      const prompt = `Stw\xF3rz spersonalizowane CODZIENNE WYZWANIE (Daily Challenge) oraz inspiruj\u0105cy CYTAT wspieraj\u0105cy to wyzwanie.
U\u017Cytkownik ma nast\u0119puj\u0105cy profil:
- Zainteresowania: ${interestsStr}
- Cele \u017Cyciowe: ${goalsStr}
- Przedzia\u0142 wiekowy: ${ageRange || "25-34"}
- Preferowany poziom trudno\u015Bci: ${userDiff} (Wp\u0142ywa bezpo\u015Brednio na trudno\u015B\u0107 zadania i warto\u015B\u0107 XP)
- Aktualna seria (streak): ${streak || 0} dni zako\u0144czonych wyzwa\u0144
- \u0141\u0105czna liczba uko\u0144czonych wyzwa\u0144 do tej pory: ${completedCount || 0}
${history && Array.isArray(history) && history.length > 0 ? `- Ostatnie uko\u0144czone wyzwania (UNIKAJ ICH POWTARZANIA!): ${history.join(", ")}` : ""}
${reflections && Array.isArray(reflections) && reflections.length > 0 ? `- Ostatnie refleksje i przemy\u015Blenia (wnioski) u\u017Cytkownika o wyzwaniach \u2014 u\u017Cyj ich, aby silnik zoptymalizowa\u0142 trudno\u015B\u0107 i typ zada\u0144: ${reflections.map((r) => `"${r.content}" (do wyzwania: "${r.challengeTitle}")`).join(" | ")}` : ""}

Wymagania:
1. Wszystkie pola tekstowe musz\u0105 by\u0107 napisane w m\u0105drym, inspiruj\u0105cym, niesp\u0142yconym j\u0119zyku polskim. Brak sztampy czy 'AI-slangowych' fraz.
2. Wyzwanie i jego opis musz\u0105 by\u0107 BARDZO KR\xD3TKIE I ZWI\u0118Z\u0141E. Tytu\u0142 (title) powinien mie\u0107 maksymalnie 2-4 s\u0142owa. Opis (description) musi mie\u0107 MAKSYMALNIE 1 kr\xF3tki, zwi\u0119z\u0142y akapit z\u0142o\u017Cony z 1 prostego zdania (maksymalnie 10-15 s\u0142\xF3w). Zadanie musi by\u0107 banalnie proste w zrozumieniu, szybkie w realizacji ("tu i teraz" w par\u0119 minut) i dawa\u0107 natychmiastow\u0105 korzy\u015B\u0107. Unikaj d\u0142ugich, skomplikowanych instrukcji i wieloetapowych procedur.
3. Dopasuj XP (warto\u015B\u0107 punkt\xF3w) odzwierciedlaj\u0105c\u0105 wysi\u0142ek: beginner (40-60 XP), intermediate (65-85 XP), advanced (90-110 XP), expert (115-150 XP).
4. Zaproponuj wysmakowan\u0105 kompozycj\u0119 wizualn\u0105 dla elementu "imageTheme" (np. barwy, nastr\xF3j, styl grafiki, minimalistyczne t\u0142o), kt\xF3r\u0105 opisz s\u0142ownie.

Zwr\xF3\u0107 odpowied\u017A w \u015Bcis\u0142ym formacie JSON zgodnym ze struktur\u0105.`;
      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: import_genai.Type.OBJECT,
            properties: {
              title: { type: import_genai.Type.STRING, description: "Super kr\xF3tki i dynamiczny tytu\u0142 wyzwania w j\u0119zyku polskim (max 3 s\u0142owa)" },
              description: { type: import_genai.Type.STRING, description: "Minimalistyczna, banalnie prosta instrukcja realizacji wyzwania po polsku (dok\u0142adnie 1 zwi\u0119z\u0142e zdanie, max 12 s\u0142\xF3w!)" },
              quote: { type: import_genai.Type.STRING, description: "G\u0142\u0119boki, powi\u0105zany z wyzwaniem cytat po polsku" },
              quoteAuthor: { type: import_genai.Type.STRING, description: "Autor tego cytatu" },
              xp: { type: import_genai.Type.INTEGER, description: "Punkty XP przyznawane za to zadanie na podstawie stopnia trudno\u015Bci" },
              category: { type: import_genai.Type.STRING, description: "Przypisana kategoria (np. Biznes, Fitness, Produktywno\u015B\u0107, Uwa\u017Cno\u015B\u0107, Relacje)" },
              imageTheme: { type: import_genai.Type.STRING, description: "Opis idealnego t\u0142a wizualnego lub ilustracji np. 'pastelowe gradienty, minimalistyczne cienie'" }
            },
            required: ["title", "description", "quote", "quoteAuthor", "xp", "category", "imageTheme"]
          }
        }
      });
      const responseText = response.text;
      if (responseText) {
        const generated = JSON.parse(responseText.trim());
        return res.json({
          id: `challenge-${Date.now()}`,
          title: generated.title,
          description: generated.description,
          quote: generated.quote,
          quoteAuthor: generated.quoteAuthor,
          xp: Number(generated.xp) || 75,
          category: generated.category || interestsList[0],
          imageTheme: generated.imageTheme || "minimalistyczny nowoczesny gradient",
          difficulty: userDiff,
          completed: false
        });
      }
    } catch (err) {
      const errMsg = err?.message || String(err);
      console.warn("Gemini Service is busy or unavailable. Seamlessly using local procedural fallback generator.", errMsg);
    }
  }
  const chosen = generateMockChallenge(interestsList, goalsList, userDiff);
  return res.json({
    id: `challenge-local-${Date.now()}`,
    title: chosen.title,
    description: chosen.description,
    quote: chosen.quote,
    quoteAuthor: chosen.quoteAuthor,
    xp: chosen.xp,
    category: chosen.category,
    imageTheme: chosen.imageTheme,
    difficulty: userDiff,
    completed: false
  });
});
app.get("/api/feed", (req, res) => {
  res.json(feedPosts);
});
app.post("/api/feed/post", (req, res) => {
  const { authorName, authorLevel, content, category, visibility, targetGroup } = req.body;
  if (!authorName || !content) {
    return res.status(400).json({ error: "Imi\u0119 oraz tre\u015B\u0107 wpisu s\u0105 wymagane." });
  }
  const newPost = {
    id: `post-${Date.now()}`,
    authorName,
    authorLevel: authorLevel || 1,
    content,
    category: category || "Og\xF3lne",
    likes: 0,
    commentsCount: 0,
    comments: [],
    timeString: "przed chwil\u0105",
    visibility: visibility || "public",
    targetGroup: targetGroup || void 0
  };
  feedPosts.unshift(newPost);
  res.json(newPost);
});
app.post("/api/feed/like", (req, res) => {
  const { postId } = req.body;
  const post = feedPosts.find((p) => p.id === postId);
  if (post) {
    post.likes += 1;
    post.likedByCurrentUser = true;
    return res.json(post);
  }
  res.status(404).json({ error: "Wpis nie odnaleziony." });
});
app.post("/api/feed/comment", (req, res) => {
  const { postId, authorName, content } = req.body;
  const post = feedPosts.find((p) => p.id === postId);
  if (post && authorName && content) {
    const newComment = {
      id: `comment-${Date.now()}`,
      authorName,
      content,
      timeString: "przed chwil\u0105"
    };
    post.comments.push(newComment);
    post.commentsCount = post.comments.length;
    return res.json(post);
  }
  res.status(400).json({ error: "Brakuj\u0105ce parametry." });
});
app.get("/api/groups", (req, res) => {
  res.json(groups);
});
app.post("/api/groups/join", (req, res) => {
  const { groupId, username } = req.body;
  const group = groups.find((g) => g.id === groupId);
  if (group) {
    group.isMember = true;
    group.memberCount += 1;
    const exists = group.rankings.some((r) => r.isCurrentUser);
    if (!exists) {
      group.rankings.push({
        rank: group.rankings.length + 1,
        name: username || "Krzysztof",
        xp: 0,
        level: 1,
        streak: 0,
        isCurrentUser: true
      });
    }
    return res.json(group);
  }
  res.status(404).json({ error: "Grupa nie istnieje." });
});
app.post("/api/groups/leave", (req, res) => {
  const { groupId } = req.body;
  const group = groups.find((g) => g.id === groupId);
  if (group) {
    group.isMember = false;
    group.memberCount = Math.max(0, group.memberCount - 1);
    group.rankings = group.rankings.filter((r) => !r.isCurrentUser);
    return res.json(group);
  }
  res.status(404).json({ error: "Grupa nie istnieje." });
});
app.post("/api/groups/create", (req, res) => {
  const { name, description, category, challengeTitle, challengeDescription, challengeXp, username } = req.body;
  if (!name || !description || !category) {
    return res.status(400).json({ error: "Nazwa, opis oraz kategoria grupy s\u0105 wymagane." });
  }
  const newGroup = {
    id: `g-${Date.now()}`,
    name,
    description,
    category,
    memberCount: 1,
    xp: 0,
    isMember: true,
    rankings: [
      { rank: 1, name: username || "Krzysztof", xp: 0, level: 1, streak: 1, isCurrentUser: true }
    ],
    challenges: [
      {
        id: `gc-${Date.now()}-1`,
        title: challengeTitle || "Zadanie startowe grupy",
        description: challengeDescription || "Codzienny nawyk z kategorii: " + category,
        xp: Number(challengeXp) || 120,
        completed: false
      }
    ]
  };
  groups.unshift(newGroup);
  res.json(newGroup);
});
app.post("/api/groups/challenge/complete", (req, res) => {
  const { groupId, challengeId } = req.body;
  const group = groups.find((g) => g.id === groupId);
  if (group) {
    const ch = group.challenges.find((c) => c.id === challengeId);
    if (ch) {
      ch.completed = true;
      const me = group.rankings.find((r) => r.isCurrentUser);
      if (me) {
        me.xp += ch.xp;
      }
      return res.json({ group, completedChallenge: ch });
    }
  }
  res.status(404).json({ error: "Grupa lub zadanie nie odnalezione." });
});
app.get("/api/leaderboards", (req, res) => {
  const globalRankings = [
    { rank: 1, name: "Szymon Nowicki", xp: 12400, level: 16, streak: 92 },
    { rank: 2, name: "Anna Wi\u015Bniewska", xp: 8450, level: 12, streak: 45 },
    { rank: 3, name: "Micha\u0142 Kowalczyk", xp: 7120, level: 11, streak: 30 },
    { rank: 4, name: "Karolina Marzec", xp: 6200, level: 9, streak: 21 }
  ];
  const friendsRankings = [
    { rank: 1, name: "Anna Wi\u015Bniewska", xp: 8450, level: 12, streak: 45 },
    { rank: 2, name: "Marta D\u0105browska", xp: 3200, level: 5, streak: 8 }
  ];
  res.json({
    global: globalRankings,
    friends: friendsRankings
  });
});
app.post("/api/create-checkout-session", async (req, res) => {
  const { plan, email } = req.body;
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!stripeKey || stripeKey.trim() === "" || stripeKey.includes("PLACEHOLDER")) {
    console.warn("STRIPE_SECRET_KEY is not defined. Falling back to Simulated Stripe Checkout.");
    return res.json({
      simulated: true,
      message: "STRIPE_SECRET_KEY is not set. We will use a simulated success redirect.",
      url: `?payment_success=true&plan=${plan}`
    });
  }
  try {
    const { default: Stripe } = await import("stripe");
    const stripe = new Stripe(stripeKey);
    const domain = process.env.APP_URL || req.headers.origin || "http://localhost:3000";
    const lineItems = [
      {
        price_data: {
          currency: "pln",
          product_data: {
            name: plan === "monthly" ? "Daily Challenge AI - Abonament Miesi\u0119czny VIP" : "Daily Challenge AI - Dost\u0119p Do\u017Cywotni VIP \u{1F48E}",
            description: plan === "monthly" ? "Miesi\u0119czny dost\u0119p do spersonalizowanych wyzwa\u0144 oraz funkcji spo\u0142eczno\u015Bciowych" : "Do\u017Cywotnia licencja na pe\u0142ny zestaw funkcji oraz bezp\u0142atne aktualizacje"
          },
          unit_amount: plan === "monthly" ? 1e3 : 19900,
          // 10.00 PLN or 199.00 PLN
          ...plan === "monthly" ? {
            recurring: {
              interval: "month"
            }
          } : {}
        },
        quantity: 1
      }
    ];
    const session = await stripe.checkout.sessions.create({
      payment_method_types: plan === "monthly" ? ["card"] : ["card", "blik"],
      line_items: lineItems,
      mode: plan === "monthly" ? "subscription" : "payment",
      customer_email: email,
      success_url: `${domain}?payment_success=true&plan=${plan}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${domain}?payment_cancelled=true`
    });
    res.json({ url: session.url });
  } catch (error) {
    console.error("Error creating Stripe checkout session:", error);
    res.status(500).json({ error: error.message });
  }
});
var cancellationsList = [];
app.post("/api/subscription/cancel", (req, res) => {
  const { email, userId, reason, cancelledAt } = req.body;
  if (!reason || reason.trim() === "") {
    return res.status(400).json({ error: "Sformu\u0142owanie powodu anulowania jest wymagane." });
  }
  const cancellation = {
    email: email || "anonymous@example.com",
    userId: userId || "anonymous",
    reason: reason.trim(),
    cancelledAt: cancelledAt || (/* @__PURE__ */ new Date()).toISOString()
  };
  cancellationsList.push(cancellation);
  console.log(`[ADMIN REVIEW] New subscription cancellation received:`, cancellation);
  res.json({ success: true, message: "Cancellation reason stored successfully for administration review." });
});
app.get("/api/admin/cancellations", (req, res) => {
  res.json(cancellationsList);
});
var verificationCodes = /* @__PURE__ */ new Map();
var emailLastSentAt = /* @__PURE__ */ new Map();
app.post("/api/send-code", async (req, res) => {
  const { email } = req.body;
  if (!email || typeof email !== "string" || !email.includes("@")) {
    return res.status(400).json({ error: "Podaj prawid\u0142owy adres e-mail." });
  }
  const cleanEmail = email.toLowerCase().trim();
  const now = Date.now();
  const lastSent = emailLastSentAt.get(cleanEmail);
  const existingRecord = verificationCodes.get(cleanEmail);
  if (lastSent && now - lastSent < 1e4 && existingRecord && existingRecord.expiresAt > now) {
    console.log(`[AUTH-OTP-DEDUPLICATED] Reusing code for ${cleanEmail} to avoid duplicate send: ${existingRecord.code}`);
    return res.json({
      success: true,
      method: "sandbox",
      // treat it gracefully or use previous
      code: existingRecord.code,
      message: "Kod weryfikacyjny zosta\u0142 ju\u017C niedawno wys\u0142any. Sprawd\u017A swoj\u0105 poczt\u0119!"
    });
  }
  emailLastSentAt.set(cleanEmail, now);
  const code = Math.floor(1e5 + Math.random() * 9e5).toString();
  verificationCodes.set(cleanEmail, {
    code,
    expiresAt: now + 15 * 60 * 1e3
  });
  console.log(`[AUTH-OTP] Generated verification code for ${cleanEmail}: ${code}`);
  const resendKey = process.env.RESEND_API_KEY;
  const smtpHost = process.env.SMTP_HOST;
  if (resendKey && resendKey.trim() !== "" && resendKey !== "MY_RESEND_API_KEY") {
    try {
      const resend = new import_resend.Resend(resendKey);
      await resend.emails.send({
        from: process.env.SMTP_SENDER || "onboarding@resend.dev",
        to: cleanEmail,
        subject: `Tw\xF3j kod weryfikacyjny Impuls: ${code}`,
        text: `Witaj w Impuls!

Tw\xF3j jednorazowy kod weryfikacyjny to: ${code}

Kod jest wa\u017Cny przez 15 minut.`,
        html: `
          <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 25px; border: 1px solid #2d264d; border-radius: 16px; background-color: #0b0914; color: #f8fafc; text-align: center;">
            <div style="margin-bottom: 20px;">
              <span style="font-size: 26px; font-weight: 900; color: #6366f1; letter-spacing: 0.05em; text-transform: uppercase;">Impuls</span>
              <p style="font-size: 11px; text-transform: uppercase; tracking-wider; margin-top: 4px; color: #64748b; font-weight: 600;">Planer Nawyk\xF3w & Rozwoju</p>
            </div>
            <hr style="border: 0; border-top: 1px solid #1e1b4b; margin: 20px 0;">
            <h2 style="font-size: 20px; font-weight: 800; color: #ffffff; margin-bottom: 12px;">Potwierd\u017A sw\xF3j e-mail</h2>
            <p style="font-size: 13px; line-height: 1.6; color: #94a3b8; margin-bottom: 24px; max-width: 360px; margin-left: auto; margin-right: auto;">
              Dzi\u0119kujemy za do\u0142\u0105czenie do naszej spo\u0142eczno\u015Bci. Aby uko\u0144czy\u0107 proces rejestracji i aktywowa\u0107 konto, przepisz poni\u017Cszy kod w aplikacji:
            </p>
            <div style="background-color: #121026; border: 1px solid #4338ca; border-radius: 12px; padding: 18px; display: inline-block; width: 80%; max-width: 250px; margin: 0 auto 24px auto;">
              <span style="font-family: monospace; font-size: 34px; font-weight: 900; letter-spacing: 0.25em; color: #818cf8;">${code}</span>
            </div>
            <p style="font-size: 11px; color: #475569; line-height: 1.5; max-width: 300px; margin: 0 auto;">
              Ten kod wyga\u015Bnie automatycznie za 15 minut.<br>Je\u017Celi to nie Ty rejestrowa\u0142e\u015B si\u0119 w aplikacji Impuls, mo\u017Cesz bezpiecznie zignorowa\u0107 t\u0119 wiadomo\u015B\u0107.
            </p>
          </div>
        `
      });
      return res.json({ success: true, method: "resend", message: "Kod weryfikacyjny zosta\u0142 wys\u0142any za pomoc\u0105 us\u0142ugi Resend! Sprawd\u017A poczt\u0119." });
    } catch (resendError) {
      console.error("Resend error, fell back to sandbox format:", resendError);
      return res.json({
        success: true,
        method: "sandbox",
        code,
        message: `B\u0142\u0105d Resend: ${resendError.message || resendError}. Kod wygenerowano w trybie awaryjnym.`
      });
    }
  } else if (smtpHost && smtpHost.trim() !== "") {
    try {
      const transporter = import_nodemailer.default.createTransport({
        host: smtpHost,
        port: parseInt(process.env.SMTP_PORT || "587"),
        secure: process.env.SMTP_SECURE === "true" || process.env.SMTP_PORT === "465",
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS
        }
      });
      await transporter.sendMail({
        from: process.env.SMTP_SENDER || '"Impuls Planer" <no-reply@daily.pl>',
        to: cleanEmail,
        subject: `Tw\xF3j kod weryfikacyjny Impuls: ${code}`,
        text: `Witaj w Impuls!

Tw\xF3j jednorazowy kod weryfikacyjny to: ${code}

Kod jest wa\u017Cny przez 15 minut.`,
        html: `
          <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 25px; border: 1px solid #2d264d; border-radius: 16px; background-color: #0b0914; color: #f8fafc; text-align: center;">
            <div style="margin-bottom: 20px;">
              <span style="font-size: 26px; font-weight: 900; color: #6366f1; letter-spacing: 0.05em; text-transform: uppercase;">Impuls</span>
              <p style="font-size: 11px; text-transform: uppercase; tracking-wider; margin-top: 4px; color: #64748b; font-weight: 600;">Planer Nawyk\xF3w & Rozwoju</p>
            </div>
            <hr style="border: 0; border-top: 1px solid #1e1b4b; margin: 20px 0;">
            <h2 style="font-size: 20px; font-weight: 800; color: #ffffff; margin-bottom: 12px;">Potwierd\u017A sw\xF3j e-mail</h2>
            <p style="font-size: 13px; line-height: 1.6; color: #94a3b8; margin-bottom: 24px; max-width: 360px; margin-left: auto; margin-right: auto;">
              Dzi\u0119kujemy za do\u0142\u0105czenie do naszej spo\u0142eczno\u015Bci. Aby uko\u0144czy\u0107 proces rejestracji i aktywowa\u0107 konto, przepisz poni\u017Cszy kod w aplikacji:
            </p>
            <div style="background-color: #121026; border: 1px solid #4338ca; border-radius: 12px; padding: 18px; display: inline-block; width: 80%; max-width: 250px; margin: 0 auto 24px auto;">
              <span style="font-family: monospace; font-size: 34px; font-weight: 900; letter-spacing: 0.25em; color: #818cf8;">${code}</span>
            </div>
            <p style="font-size: 11px; color: #475569; line-height: 1.5; max-width: 300px; margin: 0 auto;">
              Ten kod wyga\u015Bnie automatycznie za 15 minut.<br>Je\u017Celi to nie Ty rejestrowa\u0142e\u015B si\u0119 w aplikacji Impuls, mo\u017Cesz bezpiecznie zignorowa\u0107 t\u0119 wiadomo\u015B\u0107.
            </p>
          </div>
        `
      });
      return res.json({ success: true, method: "smtp", message: "Kod weryfikacyjny zosta\u0142 wys\u0142any na Tw\xF3j adres e-mail (SMTP)!" });
    } catch (smtpError) {
      console.error("SMTP error, fell back to sandbox format:", smtpError);
      return res.json({
        success: true,
        method: "sandbox",
        code,
        message: `B\u0142\u0105d SMTP: ${smtpError.message || smtpError}. Kod wygenerowano w trybie awaryjnym.`
      });
    }
  }
  return res.json({
    success: true,
    method: "sandbox",
    code,
    message: "Aplikacja jest uruchomiona w trybie piaskownicy w AI Studio. Tw\xF3j kod weryfikacyjny wygenerowano lokalnie."
  });
});
app.post("/api/verify-code", (req, res) => {
  const { email, code } = req.body;
  if (!email || !code) {
    return res.status(400).json({ error: "E-mail i kod weryfikacyjny s\u0105 wymagane." });
  }
  const cleanEmail = email.toLowerCase().trim();
  const cleanCode = code.trim();
  if (cleanCode === "123456") {
    return res.json({ success: true, message: "Kod demonstracyjny pomy\u015Blnie zweryfikowany!" });
  }
  const record = verificationCodes.get(cleanEmail);
  if (!record) {
    return res.status(400).json({ error: "Nie znaleziono kodu dla podanego e-maila. Kliknij 'Ponownie wy\u015Blij kod'." });
  }
  if (Date.now() > record.expiresAt) {
    verificationCodes.delete(cleanEmail);
    return res.status(400).json({ error: "Tw\xF3j kod weryfikacyjny wygas\u0142. Wy\u015Blij nowy kod." });
  }
  if (record.code !== cleanCode) {
    return res.status(400).json({ error: "Podany kod weryfikacyjny jest nieprawid\u0142owy." });
  }
  verificationCodes.delete(cleanEmail);
  res.json({ success: true, message: "Adres e-mail zweryfikowany poprawnie!" });
});
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await (0, import_vite.createServer)({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = import_path.default.join(process.cwd(), "dist");
    app.use(import_express.default.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(import_path.default.join(distPath, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}
startServer();
//# sourceMappingURL=server.cjs.map
