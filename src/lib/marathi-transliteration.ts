/**
 * Lightweight deterministic English -> Marathi (Devanagari) phonetic transliteration helper.
 * Strictly for internal Party lookup, bilingual search, and optional WhatsApp greetings.
 * NEVER printed on Tax Invoices, Estimate Memos, or Ledger PDFs.
 */

const WORD_DICTIONARY: Record<string, string> = {
  // Business suffixes & terms
  traders: 'ट्रेडर्स',
  trading: 'ट्रेडिंग',
  hardware: 'हार्डवेअर',
  electrical: 'इलेक्ट्रिकल',
  electricals: 'इलेक्ट्रिकल्स',
  electronics: 'इलेक्ट्रॉनिक्स',
  enterprises: 'एंटरप्रायझेस',
  enterprise: 'एंटरप्रायझेस',
  industries: 'इंडस्ट्रीज',
  industry: 'इंडस्ट्री',
  stores: 'स्टोअर्स',
  store: 'स्टोअर',
  agency: 'एजन्सी',
  agencies: 'एजन्सीज',
  associates: 'असोसिएट्स',
  company: 'कंपनी',
  co: 'कंपनी',
  pvt: 'प्रा.',
  ltd: 'लि.',
  private: 'प्रायव्हेट',
  limited: 'लिमिटेड',
  llp: 'एलएलपी',
  sons: 'सन्स',
  brothers: 'ब्रदर्स',
  bros: 'ब्रदर्स',
  builders: 'बिल्डर्स',
  developers: 'डेव्हलपर्स',
  corporation: 'कॉर्पोरेशन',
  corp: 'कॉर्प',
  supplies: 'सप्लाइज',
  supply: 'सप्लाय',
  sales: 'सेल्स',
  service: 'सर्व्हिस',
  services: 'सर्व्हिसेस',
  distributors: 'डिस्ट्रिब्युटर्स',
  distributor: 'डिस्ट्रिब्युटर',
  wholesale: 'होलसेल',
  wholesaler: 'होलसेलर',
  retail: 'रिटेल',
  retailers: 'रिटेलर्स',
  mart: 'मार्ट',
  emporium: 'एम्पोरियम',
  and: 'अँड',
  of: 'ऑफ',
  the: 'द',
  new: 'न्यू',
  shree: 'श्री',
  shri: 'श्री',
  sai: 'साई',
  ganesh: 'गणेश',
  mahalaxmi: 'महालक्ष्मी',
  om: 'ओम',
  balaji: 'बालाजी',
  ambika: 'अंबिका',
  vikas: 'विकास',
  krishna: 'कृष्ण',
  ram: 'राम',
  hanuman: 'हनुमान',
  bharat: 'भारत',
  national: 'नॅशनल',
  royal: 'रॉयल',
  super: 'सुपर',
  star: 'स्टार',
  apex: 'अपेक्स',

  // Address & area tokens
  shop: 'दुकान',
  no: 'नं.',
  plot: 'प्लॉट',
  gala: 'गाळा',
  floor: 'मजला',
  building: 'इमारत',
  complex: 'कॉम्प्लेक्स',
  apt: 'अपार्टमेंट',
  apartment: 'अपार्टमेंट',
  market: 'मार्केट',
  chowk: 'चौक',
  road: 'रोड',
  rd: 'रोड',
  lane: 'लेन',
  galli: 'गल्ली',
  street: 'स्ट्रीट',
  main: 'मुख्य',
  near: 'जवळ',
  opp: 'समोर',
  opposite: 'समोर',
  behind: 'मागे',
  beside: 'शेजारी',
  sector: 'सेक्टर',
  phase: 'फेज',
  midc: 'एमआयडीसी',
  industrial: 'इंडस्ट्रियल',
  estate: 'इस्टेट',
  area: 'परिसर',
  nagar: 'नगर',
  peth: 'पेठ',
  pura: 'पुरा',
  pur: 'पूर',
  wadi: 'वाडी',
  gaon: 'गाव',
  tal: 'ता.',
  taluka: 'तालुका',
  dist: 'जि.',
  district: 'जिल्हा',
  pune: 'पुणे',
  mumbai: 'मुंबई',
  satara: 'सातारा',
  kolhapur: 'कोल्हापूर',
  sangli: 'सांगली',
  solapur: 'सोलापूर',
  nashik: 'नाशिक',
  nagpur: 'नागपूर',
  thane: 'ठाणे',
  maharashtra: 'महाराष्ट्र',
  india: 'भारत',
  kondhwa: 'कोंढवा',
  baner: 'बाणेर',
  raviwar: 'रविवार',
  karad: 'कराड',
  wai: 'वाई',
  andheri: 'अंधेरी',
  east: 'पूर्व',
  west: 'पश्चिम',
  north: 'उत्तर',
  south: 'दक्षिण',
  pin: 'पिन',
  pincode: 'पिनकोड',
};

const CONSONANTS: [string, string][] = [
  ['ksh', 'क्ष'],
  ['dny', 'ज्ञ'],
  ['gy', 'ज्ञ'],
  ['chh', 'छ'],
  ['shh', 'ष'],
  ['kh', 'ख'],
  ['gh', 'घ'],
  ['ch', 'च'],
  ['jh', 'झ'],
  ['th', 'थ'],
  ['dh', 'ध'],
  ['ph', 'फ'],
  ['bh', 'भ'],
  ['sh', 'श'],
  ['ng', 'ंग'],
  ['ny', 'ञ'],
  ['k', 'क'],
  ['g', 'ग'],
  ['c', 'क'],
  ['j', 'ज'],
  ['t', 'त'],
  ['d', 'द'],
  ['n', 'न'],
  ['p', 'प'],
  ['f', 'फ'],
  ['b', 'ब'],
  ['m', 'म'],
  ['y', 'य'],
  ['r', 'र'],
  ['l', 'ल'],
  ['v', 'व'],
  ['w', 'व'],
  ['s', 'स'],
  ['h', 'ह'],
  ['z', 'झ'],
  ['q', 'क'],
  ['x', 'क्स'],
];

const INITIAL_VOWELS: [string, string][] = [
  ['aa', 'आ'],
  ['ee', 'ई'],
  ['ii', 'ई'],
  ['oo', 'ऊ'],
  ['uu', 'ऊ'],
  ['ai', 'ऐ'],
  ['au', 'औ'],
  ['ou', 'औ'],
  ['a', 'अ'],
  ['e', 'ए'],
  ['i', 'इ'],
  ['o', 'ओ'],
  ['u', 'उ'],
];

const VOWEL_MATRAS: [string, string][] = [
  ['aa', 'ा'],
  ['ee', 'ी'],
  ['ii', 'ी'],
  ['oo', 'ू'],
  ['uu', 'ू'],
  ['ai', 'ै'],
  ['au', 'ौ'],
  ['ou', 'ौ'],
  ['a', ''],
  ['e', 'े'],
  ['i', 'ि'],
  ['o', 'ो'],
  ['u', 'ु'],
];

function transliterateWordPhonetic(word: string): string {
  const lower = word.toLowerCase();
  if (!lower) return '';
  if (WORD_DICTIONARY[lower]) {
    return WORD_DICTIONARY[lower];
  }
  // Leave pure numbers and symbols intact
  if (/^[0-9\-/.,&()+]+$/.test(word)) {
    return word;
  }

  let out = '';
  let i = 0;
  let prevWasConsonant = false;

  while (i < lower.length) {
    const rest = lower.slice(i);

    if (prevWasConsonant) {
      let matchedMatra = false;
      for (const [lat, matra] of VOWEL_MATRAS) {
        if (rest.startsWith(lat)) {
          out += matra;
          i += lat.length;
          prevWasConsonant = false;
          matchedMatra = true;
          break;
        }
      }
      if (matchedMatra) continue;
    } else {
      let matchedVowel = false;
      for (const [lat, vow] of INITIAL_VOWELS) {
        if (rest.startsWith(lat)) {
          out += vow;
          i += lat.length;
          prevWasConsonant = false;
          matchedVowel = true;
          break;
        }
      }
      if (matchedVowel) continue;
    }

    let matchedCons = false;
    for (const [lat, cons] of CONSONANTS) {
      if (rest.startsWith(lat)) {
        if (prevWasConsonant) {
          // Handle nasal 'n' or 'm' cleanly as anusvara before another consonant
          if (out.endsWith('न') || out.endsWith('म')) {
            out = out.slice(0, -1) + 'ं' + cons;
          } else {
            out += '्' + cons;
          }
        } else {
          out += cons;
        }
        i += lat.length;
        prevWasConsonant = true;
        matchedCons = true;
        break;
      }
    }
    if (matchedCons) continue;

    // Fallback for digits / punctuation inside alphanumeric tokens
    out += word[i];
    i += 1;
    prevWasConsonant = false;
  }

  return out;
}

/**
 * Transliterates an English ledger name or address into Marathi Devanagari text.
 */
export function transliterateToMarathi(input: string): string {
  if (!input || !input.trim()) return '';
  // Split while preserving whitespace and punctuation separators
  const tokens = input.split(/([,\s./\-&()+]+)/);
  return tokens
    .map((tok) => {
      if (!tok) return '';
      if (/^[,\s./\-&()+]+$/.test(tok)) return tok;
      if (tok === '&') return 'अँड';
      return transliterateWordPhonetic(tok);
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}
