/**
 * English Lemmatizer & Inflection Utility
 * Provides comprehensive bidirectional morphological normalization and inflection generation
 * for verbs, nouns, adjectives, and continuous/discontinuous multi-word expressions.
 */

// Comprehensive irregular verb forms mapping
// Format: [base, 3rd-person-s, past, past-participle, -ing]
export const IRREGULAR_VERBS_TABLE: Array<[string, string, string, string, string]> = [
  ['be', 'is', 'was', 'been', 'being'],
  ['have', 'has', 'had', 'had', 'having'],
  ['do', 'does', 'did', 'done', 'doing'],
  ['go', 'goes', 'went', 'gone', 'going'],
  ['say', 'says', 'said', 'said', 'saying'],
  ['get', 'gets', 'got', 'gotten', 'getting'],
  ['make', 'makes', 'made', 'made', 'making'],
  ['know', 'knows', 'knew', 'known', 'knowing'],
  ['think', 'thinks', 'thought', 'thought', 'thinking'],
  ['take', 'takes', 'took', 'taken', 'taking'],
  ['see', 'sees', 'saw', 'seen', 'seeing'],
  ['come', 'comes', 'came', 'come', 'coming'],
  ['look', 'looks', 'looked', 'looked', 'looking'],
  ['want', 'wants', 'wanted', 'wanted', 'wanting'],
  ['give', 'gives', 'gave', 'given', 'giving'],
  ['use', 'uses', 'used', 'used', 'using'],
  ['find', 'finds', 'found', 'found', 'finding'],
  ['tell', 'tells', 'told', 'told', 'telling'],
  ['ask', 'asks', 'asked', 'asked', 'asking'],
  ['work', 'works', 'worked', 'worked', 'working'],
  ['seem', 'seems', 'seemed', 'seemed', 'seeming'],
  ['feel', 'feels', 'felt', 'felt', 'feeling'],
  ['try', 'tries', 'tried', 'tried', 'trying'],
  ['leave', 'leaves', 'left', 'left', 'leaving'],
  ['call', 'calls', 'called', 'called', 'calling'],
  ['keep', 'keeps', 'kept', 'kept', 'keeping'],
  ['hold', 'holds', 'held', 'held', 'holding'],
  ['turn', 'turns', 'turned', 'turned', 'turning'],
  ['begin', 'begins', 'began', 'begun', 'beginning'],
  ['show', 'shows', 'showed', 'shown', 'showing'],
  ['hear', 'hears', 'heard', 'heard', 'hearing'],
  ['play', 'plays', 'played', 'played', 'playing'],
  ['run', 'runs', 'ran', 'run', 'running'],
  ['move', 'moves', 'moved', 'moved', 'moving'],
  ['live', 'lives', 'lived', 'lived', 'living'],
  ['believe', 'believes', 'believed', 'believed', 'believing'],
  ['bring', 'brings', 'brought', 'brought', 'bringing'],
  ['happen', 'happens', 'happened', 'happened', 'happening'],
  ['write', 'writes', 'wrote', 'written', 'writing'],
  ['provide', 'provides', 'provided', 'provided', 'providing'],
  ['sit', 'sits', 'sat', 'sat', 'sitting'],
  ['stand', 'stands', 'stood', 'stood', 'standing'],
  ['lose', 'loses', 'lost', 'lost', 'losing'],
  ['pay', 'pays', 'paid', 'paid', 'paying'],
  ['meet', 'meets', 'met', 'met', 'meeting'],
  ['include', 'includes', 'included', 'included', 'including'],
  ['continue', 'continues', 'continued', 'continued', 'continuing'],
  ['set', 'sets', 'set', 'set', 'setting'],
  ['learn', 'learns', 'learned', 'learned', 'learning'],
  ['change', 'changes', 'changed', 'changed', 'changing'],
  ['lead', 'leads', 'led', 'led', 'leading'],
  ['understand', 'understands', 'understood', 'understood', 'understanding'],
  ['watch', 'watches', 'watched', 'watched', 'watching'],
  ['follow', 'follows', 'followed', 'followed', 'following'],
  ['stop', 'stops', 'stopped', 'stopped', 'stopping'],
  ['create', 'creates', 'created', 'created', 'creating'],
  ['speak', 'speaks', 'spoke', 'spoken', 'speaking'],
  ['read', 'reads', 'read', 'read', 'reading'],
  ['spend', 'spends', 'spent', 'spent', 'spending'],
  ['grow', 'grows', 'grew', 'grown', 'growing'],
  ['open', 'opens', 'opened', 'opened', 'opening'],
  ['walk', 'walks', 'walked', 'walked', 'walking'],
  ['win', 'wins', 'won', 'won', 'winning'],
  ['teach', 'teaches', 'taught', 'taught', 'teaching'],
  ['offer', 'offers', 'offered', 'offered', 'offering'],
  ['remember', 'remembers', 'remembered', 'remembered', 'remembering'],
  ['consider', 'considers', 'considered', 'considered', 'considering'],
  ['appear', 'appears', 'appeared', 'appeared', 'appearing'],
  ['buy', 'buys', 'bought', 'bought', 'buying'],
  ['serve', 'serves', 'served', 'served', 'serving'],
  ['die', 'dies', 'died', 'died', 'dying'],
  ['send', 'sends', 'sent', 'sent', 'sending'],
  ['expect', 'expects', 'expected', 'expected', 'expecting'],
  ['build', 'builds', 'built', 'built', 'building'],
  ['stay', 'stays', 'stayed', 'stayed', 'staying'],
  ['fall', 'falls', 'fell', 'fallen', 'falling'],
  ['cut', 'cuts', 'cut', 'cut', 'cutting'],
  ['reach', 'reaches', 'reached', 'reached', 'reaching'],
  ['kill', 'kills', 'killed', 'killed', 'killing'],
  ['remain', 'remains', 'remained', 'remained', 'remaining'],
  ['suggest', 'suggests', 'suggested', 'suggested', 'suggesting'],
  ['raise', 'raises', 'raised', 'raised', 'raising'],
  ['pass', 'passes', 'passed', 'passed', 'passing'],
  ['sell', 'sells', 'sold', 'sold', 'selling'],
  ['require', 'requires', 'required', 'required', 'requiring'],
  ['report', 'reports', 'reported', 'reported', 'reporting'],
  ['decide', 'decides', 'decided', 'decided', 'deciding'],
  ['pull', 'pulls', 'pulled', 'pulled', 'pulling'],
  ['break', 'breaks', 'broke', 'broken', 'breaking'],
  ['produce', 'produces', 'produced', 'produced', 'producing'],
  ['eat', 'eats', 'ate', 'eaten', 'eating'],
  ['catch', 'catches', 'caught', 'caught', 'catching'],
  ['draw', 'draws', 'drew', 'drawn', 'drawing'],
  ['choose', 'chooses', 'chose', 'chosen', 'choosing'],
  ['wear', 'wears', 'wore', 'worn', 'wearing'],
  ['hide', 'hides', 'hid', 'hidden', 'hiding'],
  ['blow', 'blows', 'blew', 'blown', 'blowing'],
  ['fly', 'flies', 'flew', 'flown', 'flying'],
  ['shake', 'shakes', 'shook', 'shaken', 'shaking'],
  ['forget', 'forgets', 'forgot', 'forgotten', 'forgetting'],
  ['hang', 'hangs', 'hung', 'hung', 'hanging'],
  ['hung', 'hangs', 'hung', 'hung', 'hanging'],
  ['seek', 'seeks', 'sought', 'sought', 'seeking'],
  ['strike', 'strikes', 'struck', 'stricken', 'striking'],
  ['shine', 'shines', 'shone', 'shone', 'shining'],
  ['drink', 'drinks', 'drank', 'drunk', 'drinking'],
  ['swim', 'swims', 'swam', 'swum', 'swimming'],
  ['sing', 'sings', 'sang', 'sung', 'singing'],
  ['freeze', 'freezes', 'froze', 'frozen', 'freezing'],
  ['creep', 'creeps', 'crept', 'crept', 'creeping'],
  ['sleep', 'sleeps', 'slept', 'slept', 'sleeping'],
  ['weep', 'weeps', 'wept', 'wept', 'weeping'],
  ['rise', 'rises', 'rose', 'risen', 'rising'],
  ['drive', 'drives', 'drove', 'driven', 'driving'],
  ['lay', 'lays', 'laid', 'laid', 'laying'],
  ['lie', 'lies', 'lay', 'lain', 'lying'],
  ['press', 'presses', 'pressed', 'pressed', 'pressing'],
  ['glance', 'glances', 'glanced', 'glanced', 'glancing'],
  ['gaze', 'gazes', 'gazed', 'gazed', 'gazing'],
  ['hesitate', 'hesitates', 'hesitated', 'hesitated', 'hesitating'],
  ['wander', 'wanders', 'wandered', 'wandered', 'wandering'],
  ['whisper', 'whispers', 'whispered', 'whispered', 'whispering'],
  ['shudder', 'shudders', 'shuddered', 'shuddered', 'shuddering'],
  ['linger', 'lingers', 'lingered', 'lingered', 'lingering'],
  ['vanish', 'vanishes', 'vanished', 'vanished', 'vanishing'],
  ['murmur', 'murmurs', 'murmured', 'murmured', 'murmuring'],
  ['arise', 'arises', 'arose', 'arisen', 'arising'],
  ['awake', 'awakes', 'awoke', 'awoken', 'awaking'],
  ['bear', 'bears', 'bore', 'born', 'bearing'],
  ['beat', 'beats', 'beat', 'beaten', 'beating'],
  ['become', 'becomes', 'became', 'become', 'becoming'],
  ['bend', 'bends', 'bent', 'bent', 'bending'],
  ['bet', 'bets', 'bet', 'bet', 'betting'],
  ['bind', 'binds', 'bound', 'bound', 'binding'],
  ['bite', 'bites', 'bit', 'bitten', 'biting'],
  ['bleed', 'bleeds', 'bled', 'bled', 'bleeding'],
  ['blow', 'blows', 'blew', 'blown', 'blowing'],
  ['breed', 'breeds', 'bred', 'bred', 'breeding'],
  ['burn', 'burns', 'burnt', 'burnt', 'burning'],
  ['burst', 'bursts', 'burst', 'burst', 'bursting'],
  ['cast', 'casts', 'cast', 'cast', 'casting'],
  ['cling', 'clings', 'clung', 'clung', 'clinging'],
  ['cost', 'costs', 'cost', 'cost', 'costing'],
  ['deal', 'deals', 'dealt', 'dealt', 'dealing'],
  ['dig', 'digs', 'dug', 'dug', 'digging'],
  ['feed', 'feeds', 'fed', 'fed', 'feeding'],
  ['fight', 'fights', 'fought', 'fought', 'fighting'],
  ['flee', 'flees', 'fled', 'fled', 'fleeing'],
  ['forbid', 'forbids', 'forbade', 'forbidden', 'forbidding'],
  ['forgive', 'forgives', 'forgave', 'forgiven', 'forgiving'],
  ['grind', 'grinds', 'ground', 'ground', 'grinding'],
  ['hurt', 'hurts', 'hurt', 'hurt', 'hurting'],
  ['kneel', 'kneels', 'knelt', 'knelt', 'kneeling'],
  ['knit', 'knits', 'knit', 'knit', 'knitting'],
  ['lend', 'lends', 'lent', 'lent', 'lending'],
  ['let', 'lets', 'let', 'let', 'letting'],
  ['light', 'lights', 'lit', 'lit', 'lighting'],
  ['mean', 'means', 'meant', 'meant', 'meaning'],
  ['mistake', 'mistakes', 'mistook', 'mistaken', 'mistaking'],
  ['overcome', 'overcomes', 'overcame', 'overcome', 'overcoming'],
  ['quit', 'quits', 'quit', 'quit', 'quitting'],
  ['rid', 'rids', 'rid', 'rid', 'ridding'],
  ['ride', 'rides', 'rode', 'ridden', 'riding'],
  ['ring', 'rings', 'rang', 'rung', 'ringing'],
  ['shed', 'sheds', 'shed', 'shed', 'shedding'],
  ['shoot', 'shoots', 'shot', 'shot', 'shooting'],
  ['shut', 'shuts', 'shut', 'shut', 'shutting'],
  ['sink', 'sinks', 'sank', 'sunk', 'sinking'],
  ['slide', 'slides', 'slid', 'slid', 'sliding'],
  ['spin', 'spins', 'spun', 'spun', 'spinning'],
  ['spit', 'spits', 'spat', 'spat', 'spitting'],
  ['split', 'splits', 'split', 'split', 'splitting'],
  ['spread', 'spreads', 'spread', 'spread', 'spreading'],
  ['spring', 'springs', 'sprang', 'sprung', 'springing'],
  ['steal', 'steals', 'stole', 'stolen', 'stealing'],
  ['stick', 'sticks', 'stuck', 'stuck', 'sticking'],
  ['sting', 'stings', 'stung', 'stung', 'stinging'],
  ['stink', 'stinks', 'stank', 'stunk', 'stinking'],
  ['swear', 'swears', 'swore', 'sworn', 'swearing'],
  ['sweep', 'sweeps', 'swept', 'swept', 'sweeping'],
  ['swing', 'swings', 'swung', 'swung', 'swinging'],
  ['tear', 'tears', 'tore', 'torn', 'tearing'],
  ['throw', 'throws', 'threw', 'thrown', 'throwing'],
  ['thrust', 'thrusts', 'thrust', 'thrust', 'thrusting'],
  ['wake', 'wakes', 'woke', 'woken', 'waking'],
  ['wet', 'wets', 'wet', 'wet', 'wetting'],
  ['wind', 'winds', 'wound', 'wound', 'winding'],
  ['withdraw', 'withdraws', 'withdrew', 'withdrawn', 'withdrawing'],
];

// Bidirectional maps
const FORM_TO_LEMMA: Record<string, string> = {
  // Common irregular extras (e.g. was, were, been)
  'am': 'be',
  'are': 'be',
  'is': 'be',
  'was': 'be',
  'were': 'be',
  'been': 'be',
  'being': 'be',
};

const LEMMA_TO_ALL_FORMS: Record<string, string[]> = {
  'be': ['be', 'is', 'am', 'are', 'was', 'were', 'been', 'being'],
};

for (const row of IRREGULAR_VERBS_TABLE) {
  const [base, ...forms] = row;
  const existing = LEMMA_TO_ALL_FORMS[base] || [base];
  const allForms = Array.from(new Set([...existing, ...forms]));
  LEMMA_TO_ALL_FORMS[base] = allForms;
  for (const f of allForms) {
    if (!FORM_TO_LEMMA[f]) {
      FORM_TO_LEMMA[f] = base;
    }
  }
}

/**
 * Normalizes an English word to its root lemma form.
 * Handles irregular tables and morphological heuristics with high precision.
 */
export function lemmatizeWord(rawWord: string): string {
  const word = rawWord.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!word) return rawWord.toLowerCase();

  // 1. Check irregular lookup table
  if (FORM_TO_LEMMA[word]) {
    return FORM_TO_LEMMA[word];
  }

  // 2. Morphological rules for regular verbs, adjectives, nouns
  // -ies -> -y (e.g. stories -> story, hurries -> hurry, tries -> try)
  if (word.endsWith('ies') && word.length > 4) {
    return word.slice(0, -3) + 'y';
  }

  // -ied -> -y (e.g. hurried -> hurry, carried -> carry, tried -> try)
  if (word.endsWith('ied') && word.length > 4) {
    return word.slice(0, -3) + 'y';
  }

  // -es -> base (e.g. watches -> watch, passes -> pass, boxes -> box, buzzes -> buzz)
  if (
    word.endsWith('es') &&
    (word.endsWith('shes') ||
      word.endsWith('ches') ||
      word.endsWith('sses') ||
      word.endsWith('xes') ||
      word.endsWith('zes'))
  ) {
    return word.slice(0, -2);
  }

  // -ing
  if (word.endsWith('ing') && word.length > 4) {
    const stem = word.slice(0, -3);
    // Double consonant: running -> run, stopping -> stop, getting -> get, swimming -> swim
    if (stem.length > 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      return stem.slice(0, -1);
    }
    // Check if known table has stem + e (e.g. taking -> take, making -> make, giving -> give)
    if (FORM_TO_LEMMA[stem + 'e']) {
      return FORM_TO_LEMMA[stem + 'e'];
    }
    // e-drop: (e.g. staring -> stare, hoping -> hope, smiling -> smile)
    if (stem.length > 2 && !/[aeiou]{2}$/.test(stem) && /[bcdfghjklmnpqrstvwxyz]$/.test(stem)) {
      // Common e-stem test
      const withE = stem + 'e';
      if (FORM_TO_LEMMA[withE]) return FORM_TO_LEMMA[withE];
    }
    return stem;
  }

  // -ed
  if (word.endsWith('ed') && word.length > 4) {
    const stem = word.slice(0, -2);
    // Double consonant: stopped -> stop, stepped -> step, begged -> beg
    if (stem.length > 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      return stem.slice(0, -1);
    }
    // Check if known table has stem + e (e.g. glanced -> glance, hesitated -> hesitate)
    if (FORM_TO_LEMMA[stem + 'e']) {
      return FORM_TO_LEMMA[stem + 'e'];
    }
    if (stem.endsWith('d') || stem.endsWith('t') || stem.endsWith('z') || stem.endsWith('c')) {
      return stem;
    }
    return stem;
  }

  // -ly (adverbs: somberly -> somber, slowly -> slow)
  if (word.endsWith('ly') && word.length > 4) {
    if (word.endsWith('ily')) {
      return word.slice(0, -3) + 'y';
    }
    return word.slice(0, -2);
  }

  // -s (plural nouns or 3rd person singular: walks -> walk, books -> book)
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) {
    return word.slice(0, -1);
  }

  return word;
}

/**
 * Generates all related inflectional and derived forms for a given single word.
 * E.g., "walk" or "walked" -> ["walk", "walks", "walked", "walking"]
 * E.g., "take" or "took" -> ["take", "takes", "took", "taken", "taking"]
 */
export function getAllWordForms(rawWord: string): string[] {
  const clean = rawWord.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!clean) return [rawWord.toLowerCase()];

  const forms = new Set<string>();
  forms.add(clean);

  // 1. Check irregular lookup
  const lemma = FORM_TO_LEMMA[clean] || lemmatizeWord(clean);
  forms.add(lemma);

  if (LEMMA_TO_ALL_FORMS[lemma]) {
    for (const f of LEMMA_TO_ALL_FORMS[lemma]) {
      forms.add(f);
    }
  }

  // 2. Regular inflection expansion from lemma
  if (lemma.length > 1) {
    // Plural / 3rd person -s / -es
    if (
      lemma.endsWith('s') ||
      lemma.endsWith('sh') ||
      lemma.endsWith('ch') ||
      lemma.endsWith('x') ||
      lemma.endsWith('z')
    ) {
      forms.add(lemma + 'es');
    } else if (lemma.endsWith('y') && !/[aeiou]y$/.test(lemma) && lemma.length > 2) {
      forms.add(lemma.slice(0, -1) + 'ies');
      forms.add(lemma.slice(0, -1) + 'ied');
      forms.add(lemma + 'ing');
    } else {
      forms.add(lemma + 's');
    }

    // Past -ed and participle -ing
    if (lemma.endsWith('e')) {
      forms.add(lemma + 'd');
      forms.add(lemma.slice(0, -1) + 'ing');
    } else {
      forms.add(lemma + 'ed');
      forms.add(lemma + 'ing');
      // Double consonant rule for CVC: e.g. stop -> stopped, stopping
      if (
        lemma.length >= 3 &&
        /[bcdfghjklmnpqrstvwxyz][aeiou][bcdfghjklmnpqrstvwxyz]$/.test(lemma) &&
        !/[wxy]$/.test(lemma)
      ) {
        const lastChar = lemma[lemma.length - 1];
        forms.add(lemma + lastChar + 'ed');
        forms.add(lemma + lastChar + 'ing');
      }
    }
  }

  return Array.from(forms);
}

/**
 * Checks if two words are inflectionally related (same lemma or form).
 * E.g., "kept" and "keep" -> true
 * E.g., "walked" and "walking" -> true
 * E.g., "took" and "takes" -> true
 */
export function areWordsInflectionallyRelated(wordA: string, wordB: string): boolean {
  const cleanA = wordA.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  const cleanB = wordB.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;

  const lemmaA = FORM_TO_LEMMA[cleanA] || lemmatizeWord(cleanA);
  const lemmaB = FORM_TO_LEMMA[cleanB] || lemmatizeWord(cleanB);
  if (lemmaA === lemmaB || lemmaA === cleanB || lemmaB === cleanA) return true;

  const formsA = getAllWordForms(cleanA);
  return formsA.includes(cleanB);
}

/**
 * Generates phrase variations with verb inflection variants for continuous phrases.
 * Supports variations on any verb word in the phrase (usually 1st or 2nd word).
 * E.g., "take it for granted" -> ["take it for granted", "took it for granted", "taken it for granted", "taking it for granted", "takes it for granted"]
 * E.g., "look forward to" -> ["look forward to", "looked forward to", "looking forward to", "looks forward to"]
 */
export function generatePhraseInflections(phrase: string): string[] {
  const clean = phrase.trim().toLowerCase();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return getAllWordForms(clean);

  const variants = new Set<string>();
  variants.add(clean);

  // Check 1st word as head verb
  const firstWordForms = getAllWordForms(words[0]);
  const rest1 = words.slice(1).join(' ');
  for (const form of firstWordForms) {
    variants.add(`${form} ${rest1}`);
  }

  // If phrase has 2+ words, also check if 2nd word is a verb (e.g. "be able to" or "fall in love")
  if (words.length > 2 && (words[0] === 'to' || words[0] === 'be')) {
    const secondWordForms = getAllWordForms(words[1]);
    for (const form of secondWordForms) {
      variants.add(`${words[0]} ${form} ${words.slice(2).join(' ')}`);
    }
  }

  return Array.from(variants);
}

/**
 * Generates phrase variations for discontinuous expressions.
 * E.g., "keep ... going" (or "kept ... going") -> ["keep ... going", "keeps ... going", "kept ... going", "keeping ... going"]
 */
export function generateDiscontinuousInflections(parts: string[]): string[] {
  if (parts.length === 0) return [];
  const firstPart = parts[0].trim().toLowerCase();
  const firstWordForms = getAllWordForms(firstPart);

  const remainder = parts.slice(1).join(' ... ');
  const variants = new Set<string>();

  for (const form of firstWordForms) {
    variants.add(`${form} ... ${remainder}`);
  }

  return Array.from(variants);
}
