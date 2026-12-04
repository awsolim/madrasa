// Presentation aid only. The read transport and server authorization enforce
// safety even when a future action does not yet have a matching label here.
export function isSupportMutation(label: string) {
  return /^(submit|send|save|delete|remove|dismiss|mark(ed)? (as )?(seen|read)|cancel (application|registration|request)|rescind|withdraw( from class|al request)?$|confirm|pay outstanding|update payment|start subscription|finish registration|complete registration|join class|register$|log ?out|sign ?out|change password|change email|add child|add student|create account|continue with google)/i.test(label.trim());
}
