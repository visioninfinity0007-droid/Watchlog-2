// 0181: questions that need someone to look at the cameras (a particular person, how long they
// stayed, what they did) are queued for the next hourly review instead of being answered from the
// day's figures. The customer is told the request was received and when to expect the answer.

const PERSON = String.raw`(person|people|man|men|woman|women|guy|lady|boy|girl|he|she|him|her|they|them|someone|somebody|anyone|visitor|guest|customer|employee|staff|guard|worker|driver|rider|delivery)`;

const PATTERNS: RegExp[] = [
  // How long / how much time a person spent or stayed.
  new RegExp(String.raw`\b(how\s+long|how\s+much\s+time|time\s+spent|spent\s+how|stay(ed)?\s+for|dwell)\b[\s\S]{0,80}\b${PERSON}\b`, "i"),
  new RegExp(String.raw`\b${PERSON}\b[\s\S]{0,80}\b(how\s+long|how\s+much\s+time|time\s+spent|stay(ed)?\s+for)\b`, "i"),
  // What a particular person did, where they went, when they came or left.
  // (one extra word is allowed around the person word: "the delivery rider", "the man outside")
  new RegExp(String.raw`\bwhat\s+(did|was)\s+(the\s+|this\s+|that\s+)?(\w+\s+)?${PERSON}(\s+\w+)?\s+(do|doing)\b`, "i"),
  new RegExp(String.raw`\bwhere\s+did\s+(the\s+|this\s+|that\s+)?(\w+\s+)?${PERSON}(\s+\w+)?\s+go\b`, "i"),
  new RegExp(String.raw`\bwhen\s+did\s+(the\s+|this\s+|that\s+)?(\w+\s+)?${PERSON}(\s+\w+)?\s+(come|arrive|enter|leave|exit|go)\b`, "i"),
  // A person described by appearance.
  /\b(wearing|dressed\s+in|in\s+(a|the)\s+\w+\s+(shirt|jacket|kameez|shalwar|uniform|dress|cap|helmet))\b/i,
  // An explicit request to look at the cameras or recordings.
  /\b(check|look\s+at|review|watch|see)\s+(the\s+)?(camera|cameras|footage|video|recording|recordings)\b/i,
  /\b(this|that|the\s+attached)\s+(image|photo|picture|screenshot)\b/i,
  // 0187: a request for the recorded video itself, or for who was at a place at a time.
  /\b(show|send|give|share|play|export|get)\s+(me\s+|us\s+)?(the\s+|a\s+|that\s+)?(video|clip|footage|recording)s?\b/i,
  /\b(video|clip|footage|recording)s?\s+(of|from|at|for)\s+(the\s+)?(\w+\s+){0,3}(at|around|between|from|this|today|yesterday|\d)/i,
  /\bwho\s+(was|were|came|entered|left|went)\s+(at|in|into|near|on|inside|outside|by|through|to)\b/i,
  new RegExp(String.raw`\bwhat\s+(the\s+|this\s+|that\s+)?(\w+\s+)?${PERSON}(\s+\w+)?\s+(was|were)\s+doing\b`, "i"),
];

export function visualReviewIntent(prompt: string): boolean {
  const text = String(prompt || "");
  if (text.trim().length < 8) return false;
  return PATTERNS.some((re) => re.test(text));
}

export function reviewRequestAck() {
  return {
    answer: "Your request has been received. Our AI will look at the cameras and recordings and reply here within 60 minutes, with the recorded video when it helps. You will also see it in Attention when the answer is ready.",
    cards: [],
    suggestions: [],
    proposed_actions: [],
    mode: "review_request",
  };
}

export function reviewRequestRefused(reason: string) {
  const tooMany = /too many open requests/i.test(reason);
  return {
    answer: tooMany
      ? "You already have several questions waiting for review at this site. Their answers will arrive here first; please ask again after that."
      : "WatchLog could not take that request just now. Please try again in a few minutes.",
    cards: [],
    suggestions: [],
    proposed_actions: [],
    mode: "review_request",
  };
}
