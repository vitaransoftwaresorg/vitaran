/** One photo waiting in the OMR review queue after a photo batch upload. */
export type ScanQueueItem = {
  kind: "file";
  file: File;
  testId?: string;
  examPattern?: string;
  /** Admin: school answer key merged over platform. */
  schoolKeyId?: string;
  /** Admin: platform/program key when the same test ID spans multiple programs. */
  answerKeyId?: string;
};
