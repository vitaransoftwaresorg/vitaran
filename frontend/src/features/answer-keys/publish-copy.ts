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
        on: "School key published. Teachers and the school portal can open this key.",
        off: "School key hidden. Only admins can open it until you publish again.",
        statusOn: "Published",
        statusOff: "Hidden",
        menuOn: "Publish school key",
        menuOff: "Hide school key",
        detailOn: "Published · Visible to this school",
        detailOff: "Hidden · Only admins can open this school key",
        hint: "This school key is separate from the platform key (even with the same test ID). Publishing only controls this school’s key — it does not publish or replace the platform key.",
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
        on: "Platform key published. Schools on this program can open it.",
        off: "Platform key hidden. Schools and teachers cannot open it until you publish again.",
        statusOn: "Published",
        statusOff: "Hidden",
        menuOn: "Publish platform key",
        menuOff: "Hide platform key",
        detailOn: "Published · Visible to schools on this program",
        detailOff: "Hidden · Only admins can open this platform key",
        hint: "This platform key is separate from any school key (even with the same test ID). Publishing only controls the shared program key — school keys keep their own publish state.",
      };
  }
}
