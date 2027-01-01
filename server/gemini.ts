import { GoogleGenAI } from "@google/genai";
import type { ReelRecord } from "../src/shared/types";

export interface GeminiTarget {
  idx: number;
  reel: ReelRecord;
  userComment: string;
  deterministicVerdict: "CORRECT" | "WRONG" | "IGNORE";
}

export interface GeminiBatchResultItem {
  verdict: "CORRECT" | "WRONG" | "IGNORE";
  reply: string;
}

export const SCRIPT_GEMINI_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
];

const MODEL_TIMEOUT_MS = 20000;

function createClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

export function hasGeminiKey(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`TIMEOUT after ${ms}ms waiting for ${label}`));
    }, ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Generates up to 10 unique French human replies in ONE Gemini Interactions API call.
 * Uses the user's exact fallback model chain from the original Apps Script.
 */
export async function generateHumanRepliesBatchWithGemini(
  targets: GeminiTarget[],
  preferredModels: string[] = SCRIPT_GEMINI_MODELS,
  onLog?: (level: "info" | "warn" | "error", msg: string) => void,
): Promise<{
  results: Record<number, GeminiBatchResultItem>;
  quotaExhausted: boolean;
  modelUsed: string | null;
}> {
  const out: Record<number, GeminiBatchResultItem> = {};
  if (targets.length === 0) {
    return { results: out, quotaExhausted: false, modelUsed: null };
  }

  const ai = createClient();
  if (!ai) {
    return { results: out, quotaExhausted: false, modelUsed: null };
  }

  const models = preferredModels
    .map((m) => m.trim())
    .filter((m) => SCRIPT_GEMINI_MODELS.includes(m));
  const modelList = models.length > 0 ? models : SCRIPT_GEMINI_MODELS;

  const isSingle = targets.length === 1;
  const itemsForPrompt = targets.map((t) => {
    const shuffledCorrect = [...t.reel.correctReplies].sort(() => Math.random() - 0.5);
    const shuffledWrong = [...t.reel.wrongReplies].sort(() => Math.random() - 0.5);
    const sampleCount = isSingle ? 3 : 2;
    return {
      idx: t.idx,
      quiz: t.reel.title,
      correctLetter: t.reel.correctOption,
      correctKeywords: t.reel.correctKeywords.slice(0, 12).join(", "),
      wrongKeywords: t.reel.wrongKeywords.slice(0, 12).join(", "),
      lockedVerdict:
        t.deterministicVerdict === "CORRECT" || t.deterministicVerdict === "WRONG"
          ? t.deterministicVerdict
          : "AUTO",
      sampleCorrect: shuffledCorrect.slice(0, sampleCount).join(" | "),
      sampleWrong: shuffledWrong.slice(0, sampleCount).join(" | "),
      userComment: t.userComment,
    };
  });

  const singleTarget = isSingle ? targets[0] : null;
  const systemInstruction = singleTarget
    ? `Tu es l'animateur humain passionné de la page Facebook "QuizLab Défi" (quiz de culture générale en français).
Voici toutes les données exactes du quiz (LA SEULE VÉRITÉ OFFICIELLE) :
- Sujet, Question et Options (A, B, C, D) : "${singleTarget.reel.title}"
- Bonne option officielle (tableau) : Lettre ${singleTarget.reel.correctOption}
- Mots-clés de la bonne réponse : "${itemsForPrompt[0].correctKeywords}"
- Mots-clés des mauvaises options / pièges : "${itemsForPrompt[0].wrongKeywords}"
- Contexte factuel (bonne réponse du tableau) : "${itemsForPrompt[0].sampleCorrect}"
- Contexte factuel (correction du tableau) : "${itemsForPrompt[0].sampleWrong}"${
        singleTarget.deterministicVerdict === "CORRECT" || singleTarget.deterministicVerdict === "WRONG"
          ? `\nIMPORTANT : Le système a déjà vérifié que ce commentaire est "${singleTarget.deterministicVerdict}". Tu DOIS renvoyer verdict="${singleTarget.deterministicVerdict}".`
          : ""
      }

RÈGLES D'ÉVALUATION STRICTES :
1. "CORRECT" : L'abonné donne la bonne lettre (${singleTarget.reel.correctOption}, même écrite "À" ou suivie de la réponse), ou écrit la bonne réponse, même avec des fautes d'orthographe.
2. "WRONG" : L'abonné choisit une mauvaise lettre, cite une mauvaise option, OU dit qu'il ne sait pas / demande la réponse ou une explication (ex: "je sais pas", "explique-moi", "quelle est la réponse ?").
3. "IGNORE" : Le commentaire est uniquement un tag d'ami, un emoji/compliment hors quiz, du spam ou une insulte. Renvoyer "" pour reply.

RÈGLES ANTI-ERREUR ABSOLUES :
- Base TOUS tes faits et la bonne lettre STRICTEMENT sur les données du tableau ci-dessus (Lettre ${singleTarget.reel.correctOption}, Contexte factuel bonne/mauvaise réponse).
- INTERDICTION ABSOLUE d'affirmer qu'une autre lettre que ${singleTarget.reel.correctOption} est la bonne réponse ou de contredire les explications fournies dans le tableau.

RÈGLES DE RÉDACTION (STYLE 100% HUMAIN, CULTIVÉ ET SPONTANÉ) :
- Rédige 1 à 2 phrases courtes (12 à 28 mots maximum), chaleureuses et naturelles, fidèles au sens du tableau.
- INTERDICTION de recopier mot à mot les phrases du "Contexte factuel" : reformule naturellement en respectant exactement les mêmes faits et la lettre ${singleTarget.reel.correctOption}.
- Si l'abonné dit "je ne sais pas" ou demande une explication, donne-lui directement la bonne réponse (${singleTarget.reel.correctOption}) avec une explication claire et bienveillante (sans dire "Pas cette fois" ni "Petite erreur").
- Ne mets JAMAIS le nom de l'abonné au début.
- INTERDICTION ABSOLUE des formules robotiques ("Félicitations !", "En effet,", "Il convient de noter").
- Renvoie un objet JSON {"results": [{"idx": ${singleTarget.idx}, "verdict": "CORRECT"|"WRONG"|"IGNORE", "reply": "<string>"}]}.`
    : `Tu es l'animateur humain passionné de la page Facebook "QuizLab Défi" (quiz de culture générale en français).
Tu reçois un tableau JSON de commentaires d'abonnés à évaluer et auxquels répondre.

RÈGLES STRICTES POUR CHAQUE ÉLÉMENT :
1. Si lockedVerdict vaut "CORRECT" ou "WRONG", tu DOIS renvoyer exactement ce verdict.
2. Si lockedVerdict vaut "AUTO" :
   - "CORRECT" : bonne lettre (correctLetter) ou bonne réponse (correctKeywords, même avec fautes d'orthographe).
   - "WRONG" : mauvaise lettre, mauvaise option (wrongKeywords), ou l'abonné dit "je sais pas" / demande la réponse.
   - "IGNORE" : tag d'ami, emoji/compliment hors quiz, spam ou insulte (reply = "").
3. RÈGLE ANTI-ERREUR ABSOLUE : correctLetter, sampleCorrect et sampleWrong issus du tableau sont la SEULE vérité officielle. INTERDICTION d'affirmer qu'une autre lettre que correctLetter est la bonne réponse ou de contredire les faits de sampleCorrect/sampleWrong.
4. Rédige 1 à 2 phrases courtes en français (12 à 28 mots max), chaleureuses, variées et 100% humaines.
5. INTERDICTION de recopier mot à mot sampleCorrect/sampleWrong ou d'écrire deux réponses identiques dans le même lot.
6. Si l'abonné dit "je ne sais pas" ou demande une explication, donne-lui la bonne réponse (correctLetter) avec bienveillance (sans dire "Pas cette fois").
7. Ne mets JAMAIS le nom de l'abonné au début. INTERDICTION des formules robotiques ("Félicitations !", "En effet,", "Il convient de noter").
8. Renvoie un objet JSON {"results": [{"idx": <number>, "verdict": "CORRECT"|"WRONG"|"IGNORE", "reply": "<string>"}]} contenant un élément pour chaque idx fourni.`;

  let allTransientOrQuota = true;

  for (const modelName of modelList) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: modelName,
          input: JSON.stringify(itemsForPrompt),
          system_instruction: systemInstruction,
          store: false,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                results: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      idx: { type: "integer" },
                      verdict: { type: "string", enum: ["CORRECT", "WRONG", "IGNORE"] },
                      reply: { type: "string" },
                    },
                    required: ["idx", "verdict", "reply"],
                  },
                },
              },
              required: ["results"],
            },
          },
        }),
        MODEL_TIMEOUT_MS,
        modelName,
      );

      allTransientOrQuota = false;
      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        onLog?.("warn", `Model [${modelName}] returned empty response. Trying fallback model.`);
        continue;
      }

      const parsed = JSON.parse(rawText) as { results?: Array<{ idx?: number; verdict?: string; reply?: string }> };
      const list = Array.isArray(parsed.results) ? parsed.results : [];
      for (const entry of list) {
        if (entry && typeof entry.idx === "number") {
          const v = entry.verdict === "CORRECT" || entry.verdict === "WRONG" ? entry.verdict : "IGNORE";
          out[entry.idx] = { verdict: v, reply: String(entry.reply || "").trim() };
        }
      }
      onLog?.("info", `Batch replies (${list.length}/${targets.length}) generated via [${modelName}].`);
      return { results: out, quotaExhausted: false, modelUsed: modelName };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/429|RESOURCE_EXHAUSTED|503|TIMEOUT|UNAVAILABLE/i.test(msg)) {
        onLog?.("warn", `Model [${modelName}] unavailable/rate-limited (${msg.slice(0, 90)}). Trying next model.`);
        continue;
      }
      if (/404|NOT_FOUND/i.test(msg)) {
        allTransientOrQuota = false;
        onLog?.("warn", `Model [${modelName}] not found. Trying next model.`);
        continue;
      }
      allTransientOrQuota = false;
      onLog?.("warn", `Model [${modelName}] error: ${msg.slice(0, 120)}`);
    }
  }

  return { results: out, quotaExhausted: allTransientOrQuota, modelUsed: null };
}
