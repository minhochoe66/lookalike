import { randomInt, randomBytes } from "node:crypto";
import { CODE_ALPHABET, CODE_LENGTH } from "@lookalike/shared";

/**
 * 현재 서버 프로세스에서 쓰는 방 코드.
 * 서버를 여러 대로 늘리면 Redis(Colyseus presence)로 옮겨야 한다.
 */
const active = new Set<string>();

export function allocateCode(): string {
  for (;;) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!active.has(code)) {
      active.add(code);
      return code;
    }
  }
}

export function releaseCode(code: string): void {
  active.delete(code);
}

/** 캐릭터 ID. 매 판 새로 만들어서 판을 넘어 추적할 수 없게 한다. */
export function randomEntityId(): string {
  return randomBytes(4).toString("base64url").slice(0, 5);
}
