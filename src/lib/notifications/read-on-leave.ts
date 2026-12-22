/** Collect exposure without changing read state. A React cleanup is deferred so
 * Strict Mode's setup/cleanup rehearsal cannot consume unread notifications. */
export function createNotificationReadVisit(onLeave: (keys: string[]) => void) {
  const displayed = new Set<string>();
  let generation = 0;
  let visible = false;
  function leave() {
    visible = false;
    if (!displayed.size) return;
    const keys = [...displayed];
    displayed.clear();
    onLeave(keys);
  }
  return {
    connect(isVisible: boolean) {
      const token = ++generation;
      if (isVisible) visible = true;
      else leave();
      return token;
    },
    show(isVisible: boolean) {
      if (isVisible) visible = true;
      else leave();
    },
    displayed(key: string) {
      if (visible && key) displayed.add(key);
    },
    leave,
    disconnect(token: number) {
      queueMicrotask(() => { if (generation === token) leave(); });
    },
  };
}
