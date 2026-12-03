// The admin's real contact number (0938456457, the one published on the
// site for support), digits only with the country code. It used to be a
// placeholder, which would have sent warehouses' payment conversations to
// whoever owned that number (security review 2026-12-03).
export const ADMIN_WHATSAPP_NUMBER = '963938456457';

// Opens a prefilled chat with the admin in a new tab. Publishing and payment
// for a banner or an advertisement package still happen manually over WhatsApp -
// these buttons just start that conversation with the right context in it.
export function contactAdminOnWhatsApp(text) {
  window.open(
    `https://wa.me/${ADMIN_WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`,
    '_blank',
    'noreferrer'
  );
}
