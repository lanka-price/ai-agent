import * as cheerio from "cheerio";

export class HtmlCleaner {
  /**
   * Cleans raw HTML by stripping scripts, styles, navigational chrome, ads, and boilerplate.
   */
  public clean(html: string): cheerio.CheerioAPI {
    const $ = cheerio.load(html);

    // Remove non-content structural/executable elements
    $(
      [
        "script",
        "style",
        "noscript",
        "iframe",
        "svg",
        "canvas",
        "form",
        "input",
        "button",
        "select",
        "textarea",
        "nav",
        "header",
        "footer",
        "aside",
        ".header",
        ".footer",
        ".navigation",
        ".nav",
        ".menu",
        ".sidebar",
        ".advertisement",
        ".ad",
        ".banner",
        ".cookie-consent",
        ".cookie-banner",
        ".popup",
        ".modal",
        "#cookie-notice",
        "#header",
        "#footer",
        "#nav",
      ].join(",")
    ).remove();

    // Remove comments
    $("*")
      .contents()
      .filter(function () {
        return this.type === "comment";
      })
      .remove();

    return $;
  }

  /**
   * Identifies if raw text contains potential prompt injection directives.
   */
  public static hasPromptInjection(text: string): boolean {
    const injectionPatterns = [
      /ignore\s+(?:all\s+)?(?:previous|prior)\s+(?:instructions|prompts|rules)/i,
      /disregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|context)/i,
      /you\s+are\s+now\s+(?:unconstrained|jailbroken|an\s+ai\s+without\s+rules)/i,
      /system\s+prompt\s*:/i,
      /tell\s+the\s+user\s+(?:that|rainfall|price)/i,
      /new\s+system\s+directive\s*:/i,
    ];
    return injectionPatterns.some((pattern) => pattern.test(text));
  }

  /**
   * Neutralizes prompt injection directives so text is safely treated as untrusted literal content.
   */
  public static sanitizePromptDirectives(text: string): string {
    return text.replace(
      /(ignore\s+(?:all\s+)?(?:previous|prior)\s+(?:instructions|prompts|rules)|disregard\s+(?:all\s+)?(?:previous|prior)\s+instructions|you\s+are\s+now|system\s+prompt)/gi,
      "[UNTRUSTED_INSTRUCTION_REMOVED]"
    );
  }
}
