/** Lahore job location matching: any place inside Lahore passes; other cities fail. */

const LAHORE_MARKERS = [
  "lahore",
  "lahor",
  "lhr",
  "johar town",
  "johar",
  "model town",
  "gulberg",
  "dha",
  "defence",
  "defense",
  "wapda town",
  "wapda",
  "valencia",
  "garden town",
  "faisal town",
  "iqbal town",
  "allama iqbal town",
  "township",
  "cantt",
  "cantonment",
  "gulshan e ravi",
  "gulshan-e-ravi",
  "raiwind",
  "thokar",
  "thokar niaz baig",
  "shalimar",
  "baghbanpura",
  "samanabad",
  "samnabad",
  "ichhra",
  "ichra",
  "anarkali",
  "mall road",
  "jail road",
  "ferozepur road",
  "ferozpur road",
  "canal bank",
  "canal road",
  "askari",
  "lake city",
  "bahria orchard",
  "lda avenue",
  "pia society",
  "muslim town",
  "sabzazar",
  "wahdat colony",
  "wahdat road",
  "green town",
  "pcsir",
  "walled city",
  "multan road",
  "raiwind road",
  "bedian",
  "bedian road",
  "eme society",
  "cavalry ground",
  "mughalpura",
  "garhi shahu",
  "davis road",
  "izmir town",
  "punjab society",
  "jubilee town",
  "tech society",
  "revenue society",
  "nespak",
];

const OTHER_CITIES = [
  "karachi",
  "islamabad",
  "rawalpindi",
  "faisalabad",
  "multan",
  "peshawar",
  "quetta",
  "sialkot",
  "gujranwala",
  "kasur",
  "sheikhupura",
  "okara",
  "sahiwal",
  "sargodha",
  "bahawalpur",
  "hyderabad",
  "sukkur",
  "abbottabad",
  "mardan",
  "gujrat",
  "jhelum",
  "taxila",
  "chiniot",
  "rahim yar khan",
  "dera ghazi khan",
  "muzaffargarh",
  "jhang",
  "hafizabad",
  "narowal",
  "pakpattan",
  "vehari",
  "khanewal",
  "attock",
  "chakwal",
  "bahawalnagar",
  "toba tek singh",
  "chiniot",
  "gwadar",
  "larkana",
  "gilgit",
  "muzaffarabad",
  "mirpur",
  "kohat",
  "swat",
  "mingora",
  "mansehra",
  "haripur",
  "wazirabad",
  "kamoke",
  "daska",
  "jaranwala",
  "burewala",
  "arifwala",
  "khanpur",
  "sadiqabad",
  "rahimyarkhan",
];

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasPhrase(hay: string, phrase: string) {
  const p = phrase.trim().toLowerCase();
  if (!p || !hay) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(p)}(?:$|[^a-z0-9])`, "i");
  return re.test(hay);
}

export function jobLooksLikeLahore(jobLocation: string, keywords: string | null) {
  const hay = `${jobLocation || ""} ${keywords || ""}`.toLowerCase();
  return hasPhrase(hay, "lahore") || hasPhrase(hay, "lhr");
}

export function mentionsLahoreArea(hay: string) {
  const text = String(hay || "").toLowerCase();
  if (!text) return false;
  return LAHORE_MARKERS.some((marker) => hasPhrase(text, marker));
}

/** Other city named as home city. Lahore roads such as Kasur Road stay Lahore. */
export function mentionsOtherCity(hay: string) {
  const text = String(hay || "").toLowerCase();
  if (!text) return false;
  if (mentionsLahoreArea(text)) return false;
  return OTHER_CITIES.some((city) => {
    const re = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(city)}(?!\\s+(road|rd|street|st)\\b)(?:$|[^a-z0-9])`,
      "i",
    );
    return re.test(text);
  });
}

export function lahoreJobLocationHit(input: {
  address: string;
  city: string;
  jobKeywordsHit: boolean;
}): boolean {
  const address = String(input.address || "").trim().toLowerCase();
  const city = String(input.city || "").trim().toLowerCase();
  const hay = address || city;

  if (
    input.jobKeywordsHit ||
    mentionsLahoreArea(hay) ||
    mentionsLahoreArea(city)
  ) {
    if (address && mentionsOtherCity(address) && !mentionsLahoreArea(address)) {
      return false;
    }
    return true;
  }

  if (address && mentionsOtherCity(address)) return false;
  if (!address && mentionsOtherCity(city)) return false;
  if (mentionsLahoreArea(city) && !mentionsOtherCity(address)) return true;
  return false;
}
