/**
 * Sign-up password rules, shared by the login page and the unit tests.
 * The account holds her client chats, so a real password is required:
 * at least 8 characters with upper case, lower case and a digit or symbol.
 */
export function passwordRequirements(pw: string) {
  return [
    { label: "at least 8 characters", ok: pw.length >= 8 },
    { label: "an upper case letter", ok: /[A-Z]/.test(pw) },
    { label: "a lower case letter", ok: /[a-z]/.test(pw) },
    { label: "a number or symbol", ok: /[0-9]/.test(pw) || /[^a-zA-Z0-9\s]/.test(pw) },
  ];
}

export function passwordMeetsRules(pw: string) {
  return passwordRequirements(pw).every((r) => r.ok);
}
