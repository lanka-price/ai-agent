import { LankaPriceState } from "../../schemas/state.js";
import { AnswerResponseSchema } from "../../schemas/response.js";

/**
 * No stored lesson. Crop teaching has to come from retrieved evidence on the farmer path.
 * This class remains so older imports do not crash; it does not name a crop or a disease.
 */
export class LessonGraphRunner {
  public async run(state: LankaPriceState): Promise<LankaPriceState> {
    const language = state.language === "si" || state.language === "ta" ? state.language : "en";
    const content = language === "si"
      ? "මේ මාර්ගයේ සුරකින ලද පාඩමක් නැහැ. උපදෙස් ලැබෙන්නේ මූලාශ්‍රයකින් පසුවයි."
      : language === "ta"
        ? "இந்த பாதையில் சேமித்த பாடம் இல்லை. வழிகாட்டுதல் ஒரு மூலத்திலிருந்து வர வேண்டும்."
        : "No fixed lesson is stored on this path. Guidance has to come from a retrieved source.";
    state.response = AnswerResponseSchema.parse({
      type: "answer",
      language,
      content,
      verifiedClaims: [],
      sources: [],
      actions: [],
    });
    return state;
  }
}
