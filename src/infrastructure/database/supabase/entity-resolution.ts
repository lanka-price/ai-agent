import { ApplicationError } from "../../../domain/errors.js";

export interface NamedEntity {
  id: number;
  name: string;
}

export const COMMODITY_ALIASES: Record<string, string> = {
  tomato: "Tomato",
  "තක්කාලි": "Tomato",
  "தக்காளி": "Tomato",
  chilli: "Green Chilli",
  miris: "Green Chilli",
  "මිරිස්": "Green Chilli",
  "மிளகாய்": "Green Chilli",
  chili: "Green Chilli",
  "green chilli": "Green Chilli",
  "green chili": "Green Chilli",
  "chilli green": "Green Chilli",
  "අමු මිරිස්": "Green Chilli",
  "பச்சை மிளகாய்": "Green Chilli",
  "big onion": "Big Onion",
  onion: "Big Onion",
  "onion big": "Big Onion",
  "ලොකු ලූනු": "Big Onion",
  "ලූනු": "Big Onion",
  "பெரிய வெங்காயம்": "Big Onion",
  potato: "Potato",
  "අල": "Potato",
  "உருளைக்கிழங்கு": "Potato",
  beans: "Beans",
  "බෝංචි": "Beans",
  "பீன்ஸ்": "Beans",
  carrot: "Carrot",
  "කැරට්": "Carrot",
  "கேரட்": "Carrot",
  cabbage: "Cabbage",
  "ගෝවා": "Cabbage",
  "கோவா": "Cabbage",
  brinjal: "Brinjal",
  eggplant: "Brinjal",
  "වම්බටු": "Brinjal",
  "கத்தரிக்காய்": "Brinjal",
  pumpkin: "Pumpkin",
  "වට්ටක්කා": "Pumpkin",
  "பூசணி": "Pumpkin",
  capsicum: "Capsicum",
};

export const MARKET_ALIASES: Record<string, string> = {
  dambulla: "Dambulla",
  "dambulla dec": "Dambulla",
  "දඹුල්ල": "Dambulla",
  "தம்புள்ளை": "Dambulla",
  colombo: "Pettah",
  "colombo market": "Pettah",
  "කොළඹ": "Pettah",
  "கொழும்பு": "Pettah",
  pettah: "Pettah",
  "pettah wh": "Pettah",
  "pettah wholesale market": "Pettah",
  "පිටකොටුව": "Pettah",
  "கொழும்பு மொத்த சந்தை": "Pettah",
  meegoda: "Meegoda",
  "meegoda dec": "Meegoda",
  keppetipola: "Keppetipola",
  "keppetipola dec": "Keppetipola",
};

export function normalizeEntityName(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en").replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

export function resolveNamedEntity<T extends NamedEntity>(
  input: string,
  entities: T[],
  kind: "commodity" | "market"
): T {
  const normalized = normalizeEntityName(input);
  if (!normalized) throw new ApplicationError("INVALID_QUERY", `${kind} is required.`);

  if (/^\d+$/.test(normalized)) {
    const byId = entities.find((entity) => entity.id === Number(normalized));
    if (byId) return byId;
  }

  const aliases = kind === "commodity" ? COMMODITY_ALIASES : MARKET_ALIASES;
  const aliasTarget = aliases[normalized];
  const target = normalizeEntityName(aliasTarget ?? normalized);
  const exact = entities.filter((entity) => normalizeEntityName(entity.name) === target);
  if (exact.length === 1) return exact[0];

  const partial = entities.filter((entity) => normalizeEntityName(entity.name).includes(target));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new ApplicationError("AMBIGUOUS_ENTITY", `Ambiguous ${kind}: ${input}`, {
      kind,
      query: input,
      candidates: partial.slice(0, 20).map(({ id, name }) => ({ id, name })),
    });
  }
  throw new ApplicationError("NO_DATA", `Unknown ${kind}: ${input}`);
}

export function searchNamedEntities<T extends NamedEntity>(input: string, entities: T[], limit = 20): T[] {
  const query = normalizeEntityName(input);
  if (!query) return [];
  return entities.filter((entity) => normalizeEntityName(entity.name).includes(query)).slice(0, limit);
}
