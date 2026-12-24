// Public Madrasa support contact, explicitly supplied by the app owner.
export const madrasaSupport = {
  name: "Amr Soliman",
  email: "awsolim@gmail.com",
  phone: "+17806559057",
  phoneLabel: "780-655-9057",
};

/** Strip query strings/fragments: callback codes and payment tokens are not support context. */
export function safeSupportPage(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value, "https://madrasa.ca");
    if (!["https:", "http:"].includes(url.protocol)) return null;
    return `${url.origin}${url.pathname}`.slice(0, 1000);
  } catch {
    return null;
  }
}
