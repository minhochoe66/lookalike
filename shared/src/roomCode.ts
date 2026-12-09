/** 헷갈리는 글자(0/O, 1/I/L)를 뺀 31자. 6자리면 약 8억 8천만 조합. */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 6;

/** 사용자가 입력한 코드를 대문자로 바꾸고 공백·하이픈을 지운다 */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function isValidCode(code: string): boolean {
  if (code.length !== CODE_LENGTH) return false;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return false;
  return true;
}
