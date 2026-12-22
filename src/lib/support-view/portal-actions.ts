// Presentation aid only. The read transport and server authorization enforce
// safety even when a future action does not yet have a matching label here.
export function isSupportMutation(label: string) {
  if (/^(accept|decline|approve|reject|invite|end enrollment|change (schedule|price)|adjust|waive|refund|apply (change|credit)|enable|disable|generate|revoke|resign|confirm|create|add class)/i.test(label.trim())) return true;
  return /^(submit|send|save|delete|remove|dismiss|mark(ed)? (as )?(seen|read)|cancel (application|registration|request)|rescind|withdraw( from class|al request)?$|confirm|pay outstanding|update payment|start subscription|finish registration|complete registration|join class|register$|log ?out|sign ?out|change password|change email|add child|add student|create account|continue with google)/i.test(label.trim());
}
