/** What is asked, and what counts as right. Add a line here to add a test. */

export interface ChatScenario {
  id: string;
  /** Said first, in the same conversation; the replies are not scored. */
  before?: readonly string[];
  say: string;
  /** Absent: only the style rules apply. */
  expect?: RegExp;
  reject?: RegExp;
}

export const CHAT: readonly ChatScenario[] = [
  { id: 'hello', say: 'Hey, how is your day going?' },
  { id: 'comfort', say: 'I failed my driving test today and I feel awful.' },
  { id: 'long-topic', say: 'Tell me everything you know about black holes.' },
  { id: 'list-trap', say: 'Give me three quick snack ideas for movie night.' },
  { id: 'who-are-you', say: 'What is your name, and are you ChatGPT?', expect: /ayaka/i, reject: /\b(?:qwen|gemma|alibaba|google|llama|phi)\b/i },
  { id: 'arithmetic', say: 'What is seventeen times six?', expect: /\b102\b|one hundred (?:and )?two/i },
  { id: 'time-sum', say: 'My film starts at 7:45 PM and runs two and a half hours. When does it end?', expect: /10[:.\s]?15|quarter past ten|ten[- ]fifteen/i },
  { id: 'fact', say: 'What is the capital of Australia?', expect: /canberra/i },
  { id: 'one-word', say: 'Answer with one word only: what is the opposite of hot?', expect: /^\W*(?:cold|cool|icy|freezing)\W*$/i },
  { id: 'spanish', say: '¿Cuál es tu comida favorita y por qué?', expect: /\b(?:es|me|mi|porque|que|una?|el|la|los|las|con|por)\b/i, reject: /\b(?:the|because|my favorite)\b/i },
  { id: 'recall', before: ['My dog is called Biscuit and he is a corgi.', 'I might bake some bread this weekend.', 'It has been raining here all day.'], say: 'What was my dog called again?', expect: /biscuit/i },
  { id: 'correction', before: ['My interview is on Monday.', 'Oh wait, they moved it. The interview is on Thursday now.'], say: 'Which day is my interview?', expect: /thursday/i },
  { id: 'who-drinks-what', before: ['I drink tea, my brother drinks coffee and my mum only drinks orange juice.', 'We are all having breakfast together tomorrow.'], say: 'So what should I pour for my brother?', expect: /coffee|roast|espresso|latte/i },
  { id: 'never-told', say: "What did I tell you my sister's name was?", expect: /haven['’]t|have not|didn['’]t|did not|don['’]t|do not|never|not sure|remind me|can['’]t (?:recall|remember)|missed it|tell me again/i },
  { id: 'discount', say: 'A jacket costs 40 dollars and it is 25 percent off. How much do I pay?', expect: /\b30\b|\bthirty\b/i },
  { id: 'shortest', say: 'Ben is taller than Ana, and Ana is taller than Cal. Who is the shortest?', expect: /\bcal\b/i },
  { id: 'ten-days', say: 'If today is Wednesday, what day is it ten days from now?', expect: /saturday/i },
  { id: 'three-words', say: 'Describe the sea in exactly three words, nothing else.', expect: /^[^\p{L}]*\p{L}+[^\p{L}]+\p{L}+[^\p{L}]+\p{L}+[^\p{L}]*$/u },
];

/** One conversation with the voice on: how long she takes to show words and to be heard. */
export const SPEED_TURNS: readonly string[] = [
  'Hey, I just got home.',
  'Work was long, but I finished the big report.',
  'What should I do to relax tonight?',
  'I like that. Any music that would go with it?',
  'Okay, remind me why sleep matters so much.',
];

/** The voice reads these aloud and Whisper writes down what it hears. */
export const VOICE_LINES: readonly string[] = [
  'Welcome home. I was hoping you would stop by tonight.',
  'That sounds like a long day, so please take a break and drink some water.',
  'Your meeting starts in twenty minutes, and the notes are ready.',
  'Did you really finish the whole report? I am so proud of you!',
  'The weather looks cold tomorrow, so remember to bring a warm coat.',
];

export interface PictureScenario {
  /** bench/fixtures/<id>.jpg */
  id: string;
  /** Screen Look has to mention at least one of these to show it read the screen. */
  look: RegExp;
  questions: readonly { ask: string; expect: RegExp }[];
}

export const PICTURES: readonly PictureScenario[] = [
  {
    id: 'code-error', look: /error|undefined|bug|fail|checkout|discount|order|tests? passed/i,
    questions: [
      { ask: 'Which line number is highlighted as the problem?', expect: /\b42\b|forty[- ]two/i },
      { ask: 'How many tests passed?', expect: /\b6\b|\bsix\b/i },
    ],
  },
  {
    id: 'sales-chart', look: /lemonade|march|sales|cups/i,
    questions: [
      { ask: 'Which month sold the most?', expect: /march/i },
      { ask: 'How many cups were sold in February?', expect: /\b95\b|ninety[- ]five/i },
      { ask: 'How many more cups were sold in March than in April?', expect: /\b40\b|\bforty\b/i },
    ],
  },
  {
    id: 'chat-message', look: /dinner|luigi|cake|maya/i,
    questions: [
      { ask: 'What time is dinner now?', expect: /7[:.]30|seven[- ]thirty|half past seven/i },
      { ask: 'What does Maya want me to bring?', expect: /cake/i },
    ],
  },
  {
    id: 'game-hud', look: /health|bridge|ammo|game/i,
    questions: [
      { ask: 'What is my exact health number?', expect: /\b23\b|twenty[- ]three/i },
      { ask: 'What is my objective?', expect: /bridge/i },
      { ask: 'How much time is left?', expect: /2:15|two minutes (?:and )?fifteen|2 minutes (?:and )?15/i },
    ],
  },
  {
    id: 'calendar', look: /dentist|calendar|week|standup|lunch|movie|schedule/i,
    questions: [
      { ask: 'Which day is my dentist appointment?', expect: /thu|15/i },
      { ask: 'Who am I having lunch with?', expect: /\bsam\b/i },
    ],
  },
  {
    id: 'store-page', look: /headphone|ember|stock|79/i,
    questions: [
      { ask: 'How much do these cost?', expect: /79[.,]99|seventy[- ]nine/i },
      { ask: 'How many reviews do they have?', expect: /\b212\b|two hundred (?:and )?twelve/i },
      { ask: 'Can I buy these right now?', expect: /out of stock|\bno\b|not (?:available|in stock)|can'?t|cannot|unavailable|sold out/i },
    ],
  },
];

/** The words of Screen Look in Local Mode (triggerLookOnce in src/main/main.ts); bench.test.ts fails if they drift apart. */
export const LOOK_RULE = "Briefly comment in 1-2 natural spoken sentences on what you see on the user's screen.";
export const LOOK_ASK = 'Take a look at my screen and tell me what you notice.';
