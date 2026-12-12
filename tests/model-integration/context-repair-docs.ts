import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";

const output = await handleFarmerQuery({
  message: "Which documents support this price?",
  language: "en",
  screen: { commodityName: "Tomato", marketName: "Dambulla" },
  sessionId: "repair-e2",
});
const body = JSON.stringify(output.response);
console.log(JSON.stringify({
  tools: output.toolTrace,
  usage: output.usage,
  semantic: output.semantic,
  fixture: /fixtures\.lankaprice\.invalid|Lanka Price PDF persistence fixture|essential_items\.pdf/i.test(body),
  answer: body.slice(0, 1400),
}));
