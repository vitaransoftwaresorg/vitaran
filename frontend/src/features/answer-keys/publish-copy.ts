/** Clear admin messaging for platform vs school answer-key publish. */

export type AnswerKeyPublishKind = "platform" | "school" | "customized";

export function answerKeyPublishKind(key: {
  school?: { id: string } | null;
  type?: string;
}): AnswerKeyPublishKind {
  if (key.school) {
    return key.type === "CUSTOMIZED" ? "customized" : "school";
  }
  return "platform";
}

export function answerKeyPublishMessages(kind: AnswerKeyPublishKind) {
  switch (kind) {
    case "school":
      return {
        on: "School key published. This school sees it instead of the platform key.",
        off: "School key hidden. This school uses the platform key again (if that one is published).",
        statusOn: "Published",
        statusOff: "Hidden",
        menuOn: "Publish school key",
        menuOff: "Hide school key",
        detailOn: "Published · Replaces platform key for this school",
        detailOff: "Hidden · School falls back to platform key",
        hint: "Publishing makes this school’s override live for teachers and the school portal. While hidden, they keep using the platform key if it is published.",
      };
    case "customized":
      return {
        on: "Answer key published. This customized school can open it now.",
        off: "Answer key hidden. This school can no longer open it.",
        statusOn: "Published",
        statusOff: "Hidden",
        menuOn: "Publish to school",
        menuOff: "Hide from school",
        detailOn: "Published · Visible to this school",
        detailOff: "Hidden · Only admins can open it",
        hint: "Publishing shares this key with the customized school and its teachers. Hidden keys stay admin-only.",
      };
    default:
      return {
        on: "Platform key published. All schools on this program can open it (unless they have their own school key).",
        off: "Platform key hidden. Schools and teachers cannot open it until you publish again.",
        statusOn: "Published",
        statusOff: "Hidden",
        menuOn: "Publish platform key",
        menuOff: "Hide platform key",
        detailOn: "Published · Visible to schools on this program",
        detailOff: "Hidden · Only admins can open this platform key",
        hint: "Publishing makes this the shared key for every school on the program. A published school key still overrides it for that school only.",
      };
  }
}
