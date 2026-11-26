import bcrypt from "bcryptjs";

// Valid 12-round bcrypt hash used for constant-time dummy verification when user is not found.
export const DUMMY_BCRYPT_HASH =
  "$2b$12$G4x81wnHtVE.kJoJKmYfLOTkWD6nWjATcRdHKTOraOuIkvyHsxuxK";

export async function hashPassword(password: string) {
  const salt = await bcrypt.genSalt(12);
  return await bcrypt.hash(password, salt);
}

export async function verifyPassword(password: string, hash: string) {
  return await bcrypt.compare(password, hash);
}
