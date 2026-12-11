import { LankaPriceState } from "../../schemas/state.js";
import { LessonResponseSchema } from "../../schemas/response.js";

export class LessonGraphRunner {
  public async run(state: LankaPriceState, stepIndex: number = 1): Promise<LankaPriceState> {
    const topic = state.entities.crops[0] || "chilli_green";

    let title = "Understanding Chilli Leaf Curl Complex (ChiLCV)";
    let content =
      "Chilli Leaf Curl Virus is transmitted solely by the adult whitefly (Bemisia tabaci). When the insect pierces leaf veins to suck sap, the virus enters the plant vascular system.";
    let practicalCheck = "Turn over young tender leaves at the top of the canopy and look for tiny powdery white insects.";
    let suggestedQuestions = [
      "How do I check my field?",
      "What should I do right now?",
      "How to prevent it in the next cycle?",
    ];

    if (state.language === "si") {
      title = "මිරිස් කොළ කොඩවීමේ රෝගය හඳුනාගනිමු";
      content =
        "මිරිස් කොළ කොඩවීමේ රෝගය බෝවන්නේ සුදු මැස්සන් (Bemisia tabaci) මගිනි. උන් යුෂ උරා බොන විට වෛරසය පැළෑටියට ඇතුළු වේ.";
      practicalCheck = "අලුත් දළුවල යටි පැත්ත නිරීක්ෂණය කර ඉතා කුඩා සුදු පැහැති මැස්සන් සිටී දැයි බලන්න.";
      suggestedQuestions = [
        "මගේ වගාව පරීක්ෂා කරන්නේ කෙසේද?",
        "දැන්ම ගත යුතු පියවර මොනවාද?",
        "ඊළඟ කන්නයේදී මෙය වළක්වා ගන්නේ කෙසේද?",
      ];
    }

    state.response = LessonResponseSchema.parse({
      type: "lesson",
      language: state.language,
      topic,
      stepIndex,
      totalSteps: 4,
      title,
      content,
      practicalCheck,
      suggestedQuestions,
      actions: [
        { id: "act_next_step", label: "Next Step: Field Verification", actionType: "learn" },
        { id: "act_inspect", label: "Ask Diagnostic Followup", actionType: "ask_followup" },
      ],
    });

    return state;
  }
}
