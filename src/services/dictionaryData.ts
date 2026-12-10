import { DictionaryEntry } from '../types';
import { lemmatizeWord } from './lemmatizer';

export const OFFLINE_DICTIONARY: Record<string, Omit<DictionaryEntry, 'term'>> = {
  // Literary & prompt-specific words
  'haggard': {
    lemma: 'haggard',
    pos: 'adj.',
    ipa: '/ˈhæɡərd/',
    meaning: 'やつれた、疲れ切った、衰弱した',
    explanation: 'Looking exhausted and unwell, especially from fatigue, worry, or suffering.',
  },
  'somberly': {
    lemma: 'somber',
    pos: 'adv.',
    ipa: '/ˈsɑːmbərli/',
    meaning: '重々しく、陰気に、重苦しく',
    explanation: 'In a grave, serious, or gloomy manner.',
  },
  'somber': {
    lemma: 'somber',
    pos: 'adj.',
    ipa: '/ˈsɑːmbər/',
    meaning: '薄暗い、陰気な、重苦しい',
    explanation: 'Dark or dull in color or tone; gloomy.',
  },
  'regression': {
    lemma: 'regression',
    pos: 'n.',
    ipa: '/rɪˈɡreʃn/',
    meaning: '後戻り、退行、復帰',
    explanation: 'A return to a former or less developed state.',
  },
  'shyster': {
    lemma: 'shyster',
    pos: 'n.',
    ipa: '/ˈʃaɪstər/',
    meaning: '悪徳弁護士、いんちき屋',
    explanation: 'A person, especially a lawyer, who uses unscrupulous, fraudulent, or deceptive methods.',
  },
  'inextricable': {
    lemma: 'inextricable',
    pos: 'adj.',
    ipa: '/ˌɪnɪkˈstrɪkəbl/',
    meaning: '解けない、脱出できない、切り離せない',
    explanation: 'Impossible to disentangle or separate.',
  },
  'somnolent': {
    lemma: 'somnolent',
    pos: 'adj.',
    ipa: '/ˈsɑːmnələnt/',
    meaning: '眠気を誘う、眠そうな',
    explanation: 'Sleepy, drowsy; causing or suggestive of sleep.',
  },
  'labyrinth': {
    lemma: 'labyrinth',
    pos: 'n.',
    ipa: '/ˈlæbərɪnθ/',
    meaning: '迷宮、迷路、入り組んだ構造',
    explanation: 'A complicated irregular network of passages or paths in which it is difficult to find one\'s way.',
  },
  'elevator': {
    lemma: 'elevator',
    pos: 'n.',
    ipa: '/ˈelɪveɪtər/',
    meaning: 'エレベーター、昇降機',
    explanation: 'A platform or compartment housed in a shaft for raising and lowering people or things.',
  },
  'slowly': {
    lemma: 'slow',
    pos: 'adv.',
    ipa: '/ˈsloʊli/',
    meaning: 'ゆっくりと、遅く',
    explanation: 'At a slow speed; not quickly.',
  },
  'press': {
    lemma: 'press',
    pos: 'v.',
    ipa: '/pres/',
    meaning: '押す、押し付ける、押し固める',
    explanation: 'Move or cause to move into a position of contact with something by exerting continuous physical force.',
  },
  'button': {
    lemma: 'button',
    pos: 'n.',
    ipa: '/ˈbʌtn/',
    meaning: 'ボタン、押しボタン',
    explanation: 'A small device on a machine that is pressed to operate it.',
  },
  'happen': {
    lemma: 'happen',
    pos: 'v.',
    ipa: '/ˈhæpən/',
    meaning: '起こる、生じる、発生する',
    explanation: 'Take place; occur.',
  },
  'nothing': {
    lemma: 'nothing',
    pos: 'pron.',
    ipa: '/ˈnʌθɪŋ/',
    meaning: '何もないこと、少しも〜ない',
    explanation: 'Not anything; no single thing.',
  },
  'walk': {
    lemma: 'walk',
    pos: 'v.',
    ipa: '/wɔːk/',
    meaning: '歩く、歩行する',
    explanation: 'Move at a regular pace by lifting and setting down each foot in turn.',
  },
  'toward': {
    lemma: 'toward',
    pos: 'prep.',
    ipa: '/tɔːrd/',
    meaning: '〜のほうへ、〜に向かって',
    explanation: 'In the direction of.',
  },
  'corridor': {
    lemma: 'corridor',
    pos: 'n.',
    ipa: '/ˈkɔːrɪdɔːr/',
    meaning: '廊下、通路',
    explanation: 'A long passage in a building from which doors lead into rooms.',
  },
  'hesitate': {
    lemma: 'hesitate',
    pos: 'v.',
    ipa: '/ˈhezɪteɪt/',
    meaning: 'ためらう、躊躇する',
    explanation: 'Pause before saying or doing something that you are unsure about.',
  },
  'glance': {
    lemma: 'glance',
    pos: 'v./n.',
    ipa: '/ɡlæns/',
    meaning: 'ちらりと見る、一瞥',
    explanation: 'Take a brief or hurried look.',
  },
  'gaze': {
    lemma: 'gaze',
    pos: 'v./n.',
    ipa: '/ɡeɪz/',
    meaning: '見つめる、凝視する',
    explanation: 'Look steadily and intently, especially in admiration, surprise, or thought.',
  },
  'murmur': {
    lemma: 'murmur',
    pos: 'v./n.',
    ipa: '/ˈmɜːrmər/',
    meaning: 'つぶやく、ささやく、ざわめき',
    explanation: 'Say something in a low, soft, or indistinct voice.',
  },
  'shudder': {
    lemma: 'shudder',
    pos: 'v./n.',
    ipa: '/ˈʃʌdər/',
    meaning: '震える、身震いする',
    explanation: 'Tremble convulsively, typically as a result of fear or revulsion.',
  },
  'anticipate': {
    lemma: 'anticipate',
    pos: 'v.',
    ipa: '/ænˈtɪsɪpeɪt/',
    meaning: '予期する、期待する、先手を打つ',
    explanation: 'Regard as probable; expect or predict.',
  },
  'bewildered': {
    lemma: 'bewildered',
    pos: 'adj.',
    ipa: '/bɪˈwɪldərd/',
    meaning: '当惑した、まごついた、途方に暮れた',
    explanation: 'Perplexed and confused; very puzzled.',
  },
  'melancholy': {
    lemma: 'melancholy',
    pos: 'n./adj.',
    ipa: '/ˈmelənkɑːli/',
    meaning: '憂鬱、哀愁、物悲しい',
    explanation: 'A feeling of pensive sadness, typically with no obvious cause.',
  },
  'exquisite': {
    lemma: 'exquisite',
    pos: 'adj.',
    ipa: '/ɪkˈskwɪzɪt/',
    meaning: '極めて美しい、精巧な、絶妙な',
    explanation: 'Extremely beautiful and, typically, delicate.',
  },
  'peculiar': {
    lemma: 'peculiar',
    pos: 'adj.',
    ipa: '/pɪˈkjuːliər/',
    meaning: '独特の、奇妙な、特有の',
    explanation: 'Strange or odd; unusual.',
  },
  'oblivious': {
    lemma: 'oblivious',
    pos: 'adj.',
    ipa: '/əˈblɪviəs/',
    meaning: '気づいていない、無頓着な、忘れて',
    explanation: 'Not aware of or not concerned about what is happening around one.',
  },
  'relentless': {
    lemma: 'relentless',
    pos: 'adj.',
    ipa: '/rɪˈlentləs/',
    meaning: '容赦ない、執拗な、途切れない',
    explanation: 'Oppressively constant; incessant.',
  },
  'stride': {
    lemma: 'stride',
    pos: 'v./n.',
    ipa: '/straɪd/',
    meaning: '大股で歩く、大股の一歩',
    explanation: 'Walk with long, decisive steps in a specified direction.',
  },
  'sigh': {
    lemma: 'sigh',
    pos: 'v./n.',
    ipa: '/saɪ/',
    meaning: 'ため息をつく、ため息',
    explanation: 'Emit a long, deep, audible breath expressing sadness, relief, or tiredness.',
  },
  'silence': {
    lemma: 'silence',
    pos: 'n.',
    ipa: '/ˈsaɪləns/',
    meaning: '沈黙、静寂、無音',
    explanation: 'Complete absence of sound.',
  },
  'shadow': {
    lemma: 'shadow',
    pos: 'n.',
    ipa: '/ˈʃædoʊ/',
    meaning: '影、陰影、薄暗がり',
    explanation: 'A dark area or shape produced by a body coming between rays of light and a surface.',
  },
  'whisper': {
    lemma: 'whisper',
    pos: 'v./n.',
    ipa: '/ˈwɪspər/',
    meaning: 'ささやく、ひそひそ話す',
    explanation: 'Speak very softly using one\'s breath without one\'s vocal cords.',
  },
  'distance': {
    lemma: 'distance',
    pos: 'n.',
    ipa: '/ˈdɪstəns/',
    meaning: '距離、隔たり、遠方',
    explanation: 'An amount of space between two things or people.',
  },
  'sudden': {
    lemma: 'sudden',
    pos: 'adj.',
    ipa: '/ˈsʌdn/',
    meaning: '突然の、思いがけない',
    explanation: 'Occurring or done quickly and unexpectedly or without warning.',
  },
  'suddenly': {
    lemma: 'sudden',
    pos: 'adv.',
    ipa: '/ˈsʌdənli/',
    meaning: '突然に、不意に',
    explanation: 'Quickly and unexpectedly.',
  },
  'curious': {
    lemma: 'curious',
    pos: 'adj.',
    ipa: '/ˈkjʊriəs/',
    meaning: '好奇心が強い、奇妙な',
    explanation: 'Eager to know or learn something; strange or unusual.',
  },
  'curiosity': {
    lemma: 'curiosity',
    pos: 'n.',
    ipa: '/ˌkjʊriˈɑːsəti/',
    meaning: '好奇心、詮索好き、珍奇な物',
    explanation: 'A strong desire to know or learn something.',
  },
  'glimmer': {
    lemma: 'glimmer',
    pos: 'v./n.',
    ipa: '/ˈɡlɪmər/',
    meaning: 'かすかに光る、かすかな光',
    explanation: 'Shine faintly with a wavering light.',
  },
  'dread': {
    lemma: 'dread',
    pos: 'v./n.',
    ipa: '/dred/',
    meaning: '恐れる、強い恐怖、不安',
    explanation: 'Anticipate with great apprehension or fear.',
  },
  'ominous': {
    lemma: 'ominous',
    pos: 'adj.',
    ipa: '/ˈɑːmɪnəs/',
    meaning: '不吉な、不穏な、前触れの',
    explanation: 'Giving the impression that something bad or unpleasant is going to happen.',
  },
  'faint': {
    lemma: 'faint',
    pos: 'adj./v.',
    ipa: '/feɪnt/',
    meaning: 'かすかな、衰弱した、気を失う',
    explanation: 'Barely perceptible; weak and dizzy.',
  },
  'resemble': {
    lemma: 'resemble',
    pos: 'v.',
    ipa: '/rɪˈzembl/',
    meaning: '似ている、類似する',
    explanation: 'Have a similar appearance to or qualities in common with someone or something.',
  },
  'dim': {
    lemma: 'dim',
    pos: 'adj.',
    ipa: '/dɪm/',
    meaning: '薄暗い、かすんだ、ぼんやりした',
    explanation: 'Not shining brightly or clearly.',
  },
  'solitary': {
    lemma: 'solitary',
    pos: 'adj.',
    ipa: '/ˈsɑːləteri/',
    meaning: '孤独な、ただ一つの、人里離れた',
    explanation: 'Done or existing alone.',
  },
  'profound': {
    lemma: 'profound',
    pos: 'adj.',
    ipa: '/prəˈfaʊnd/',
    meaning: '深い、深刻な、深遠な',
    explanation: 'Very great or intense; having deep insight.',
  },
  'elusive': {
    lemma: 'elusive',
    pos: 'adj.',
    ipa: '/ɪˈluːsɪv/',
    meaning: '捕らえにくい、つかみどころのない',
    explanation: 'Difficult to find, catch, or achieve.',
  },
  'vague': {
    lemma: 'vague',
    pos: 'adj.',
    ipa: '/veɪɡ/',
    meaning: '曖昧な、漠然とした、かすかな',
    explanation: 'Of uncertain, indefinite, or unclear character or meaning.',
  },
  'tremble': {
    lemma: 'tremble',
    pos: 'v.',
    ipa: '/ˈtrembl/',
    meaning: '震える、身震いする',
    explanation: 'Shake involuntarily, typically as a result of anxiety, excitement, or frailty.',
  },
  'eerie': {
    lemma: 'eerie',
    pos: 'adj.',
    ipa: '/ˈɪri/',
    meaning: '不気味な、薄気味悪い',
    explanation: 'Strange and frightening.',
  },
  'compel': {
    lemma: 'compel',
    pos: 'v.',
    ipa: '/kəmˈpel/',
    meaning: '強制する、強いる、引き起こす',
    explanation: 'Force or oblige someone to do something.',
  },
  'yearn': {
    lemma: 'yearn',
    pos: 'v.',
    ipa: '/jɜːrn/',
    meaning: '切望する、熱望する、懐かしむ',
    explanation: 'Have an intense feeling of longing for something.',
  },
  'ponder': {
    lemma: 'ponder',
    pos: 'v.',
    ipa: '/ˈpɑːndər/',
    meaning: '熟考する、じっくり考える',
    explanation: 'Think about something carefully, especially before making a decision.',
  },
  'fragile': {
    lemma: 'fragile',
    pos: 'adj.',
    ipa: '/ˈfrædʒl/',
    meaning: '壊れやすい、もろい、繊細な',
    explanation: 'Easily broken or damaged.',
  },
  'illuminate': {
    lemma: 'illuminate',
    pos: 'v.',
    ipa: '/ɪˈluːmɪneɪt/',
    meaning: '照らす、解明する、明らかにする',
    explanation: 'Light up; help to clarify or explain.',
  },
  'linger': {
    lemma: 'linger',
    pos: 'v.',
    ipa: '/ˈlɪŋɡər/',
    meaning: 'いつまでも残る、長居する、ぐずぐずする',
    explanation: 'Stay in a place longer than necessary because of a reluctance to leave.',
  },
  'unsettling': {
    lemma: 'unsettling',
    pos: 'adj.',
    ipa: '/ʌnˈsetlɪŋ/',
    meaning: '落ち着かない、不安にさせる',
    explanation: 'Causing anxiety or unease; disturbing.',
  },
  'inevitable': {
    lemma: 'inevitable',
    pos: 'adj.',
    ipa: '/ɪnˈevɪtəbl/',
    meaning: '避けられない、必然的な',
    explanation: 'Certain to happen; unavoidable.',
  },
  'vanish': {
    lemma: 'vanish',
    pos: 'v.',
    ipa: '/ˈvænɪʃ/',
    meaning: '消える、見えなくなる、消滅する',
    explanation: 'Disappear suddenly and completely.',
  },
  'comprehend': {
    lemma: 'comprehend',
    pos: 'v.',
    ipa: '/ˌkɑːmprɪˈhend/',
    meaning: '理解する、把握する、包含する',
    explanation: 'Grasp mentally; understand.',
  },
  'reluctance': {
    lemma: 'reluctance',
    pos: 'n.',
    ipa: '/rɪˈlʌktəns/',
    meaning: '気が進まないこと、不本意、抵抗',
    explanation: 'Unwillingness or disinclination to do something.',
  },
  'solitude': {
    lemma: 'solitude',
    pos: 'n.',
    ipa: '/ˈsɑːlətuːd/',
    meaning: '孤独、独居、人里離れた場所',
    explanation: 'The state or situation of being alone.',
  },
  'reminisce': {
    lemma: 'reminisce',
    pos: 'v.',
    ipa: '/ˌremɪˈnɪs/',
    meaning: '思い出を語る、追憶する',
    explanation: 'Indulge in enjoyable recollection of past events.',
  },
  'nostalgia': {
    lemma: 'nostalgia',
    pos: 'n.',
    ipa: '/nəˈstældʒə/',
    meaning: '郷愁、ノスタルジー、昔を懐かしむ気持ち',
    explanation: 'A sentimental longing or wistful affection for the past.',
  },
  'apprehension': {
    lemma: 'apprehension',
    pos: 'n.',
    ipa: '/ˌæprɪˈhenʃn/',
    meaning: '不安、懸念、逮捕、理解',
    explanation: 'Anxiety or fear that something bad or unpleasant will happen.',
  },
  'resilient': {
    lemma: 'resilient',
    pos: 'adj.',
    ipa: '/rɪˈzɪliənt/',
    meaning: '立ち直りが早い、弾力性のある、快復力のある',
    explanation: 'Able to withstand or recover quickly from difficult conditions.',
  },
  'lucid': {
    lemma: 'lucid',
    pos: 'adj.',
    ipa: '/ˈluːsɪd/',
    meaning: '明快な、頭の冴えた、澄んだ',
    explanation: 'Expressed clearly; easy to understand; showing ability to think clearly.',
  },
  'tenacious': {
    lemma: 'tenacious',
    pos: 'adj.',
    ipa: '/təˈneɪʃəs/',
    meaning: '粘り強い、固執する、握って離さない',
    explanation: 'Tending to keep a firm hold of something; clinging or adhering closely.',
  },
  'subtle': {
    lemma: 'subtle',
    pos: 'adj.',
    ipa: '/ˈsʌtl/',
    meaning: '微妙な、かすかな、繊細な',
    explanation: 'So delicate or precise as to be difficult to analyze or describe.',
  },
  'vivid': {
    lemma: 'vivid',
    pos: 'adj.',
    ipa: '/ˈvɪvɪd/',
    meaning: '鮮やかな、鮮明な、生き生きとした',
    explanation: 'Producing powerful feelings or strong, clear images in the mind.',
  },
  'serene': {
    lemma: 'serene',
    pos: 'adj.',
    ipa: '/səˈriːn/',
    meaning: '穏やかな、澄み渡った、落ち着いた',
    explanation: 'Calm, peaceful, and untroubled; tranquil.',
  },
  'intricate': {
    lemma: 'intricate',
    pos: 'adj.',
    ipa: '/ˈɪntrɪkət/',
    meaning: '複雑な、入り組んだ、精巧な',
    explanation: 'Very complicated or detailed.',
  },
};

/**
 * Common English Idioms & Multi-word Expressions Dictionary
 */
export const COMMON_PHRASES: Record<string, { meaning: string; explanation: string }> = {
  'take it for granted': {
    meaning: '〜を当然のことと思う、軽視する',
    explanation: 'To fail to properly appreciate someone or something, especially as a result of overfamiliarity.',
  },
  'take for granted': {
    meaning: '〜を当然のことと思う',
    explanation: 'Assume something is true or will always be available without giving it thought.',
  },
  'at first glance': {
    meaning: '一見したところでは、一目見て',
    explanation: 'When first considering or looking at something.',
  },
  'out of the blue': {
    meaning: '思いがけず、突然に',
    explanation: 'Without warning; unexpectedly.',
  },
  'in spite of': {
    meaning: '〜にもかかわらず',
    explanation: 'Without being affected by; regardless of.',
  },
  'come to an end': {
    meaning: '終わりを告げる、終了する',
    explanation: 'To finish or conclude.',
  },
  'catch a glimpse of': {
    meaning: '〜をちらりと目にする',
    explanation: 'To see something for a very brief moment.',
  },
  'make sense': {
    meaning: '意味をなす、筋が通っている',
    explanation: 'Be intelligible, justifiable, or practicable.',
  },
  'give up': {
    meaning: '諦める、断念する',
    explanation: 'Cease making an effort; admit defeat.',
  },
  'bear in mind': {
    meaning: '心に留めておく、忘れないでおく',
    explanation: 'Remember or take into account when making a decision.',
  },
  'keep an eye on': {
    meaning: '〜を見張る、目を離さない',
    explanation: 'Watch or pay close attention to something or someone.',
  },
  'piece of mind': {
    meaning: '安心、心の平穏',
    explanation: 'A feeling of being safe or free from worry.',
  },
};

/**
 * Looks up a word in the offline dictionary.
 * Checks original word, lowercased word, and lemmatized word.
 */
export function lookupWordOffline(rawWord: string): DictionaryEntry | null {
  const clean = rawWord.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!clean) return null;

  // 1. Direct hit
  if (OFFLINE_DICTIONARY[clean]) {
    return {
      term: clean,
      ...OFFLINE_DICTIONARY[clean],
    };
  }

  // 2. Lemma hit
  const lemma = lemmatizeWord(clean);
  if (OFFLINE_DICTIONARY[lemma]) {
    const entry = OFFLINE_DICTIONARY[lemma];
    return {
      term: clean,
      ...OFFLINE_DICTIONARY[lemma],
    };
  }

  // 3. Check phrases
  if (COMMON_PHRASES[clean]) {
    const p = COMMON_PHRASES[clean];
    return {
      term: clean,
      lemma: clean,
      pos: 'phrase',
      ipa: '',
      meaning: p.meaning,
      explanation: p.explanation,
    };
  }

  return null;
}
