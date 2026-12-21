import { describe, expect, it } from 'vitest';
import { passwordPolicyError } from './password-policy.js';

describe('passwordPolicyError', () => {
  it('aplica a mesma política do cadastro do proprietário', () => {
    expect(passwordPolicyError('a'.repeat(12), 'a'.repeat(12))).toBeNull();
    expect(passwordPolicyError('a'.repeat(11), 'a'.repeat(11))).toMatch(/pelo menos 12/);
    expect(passwordPolicyError('a'.repeat(257), 'a'.repeat(257))).toMatch(/no máximo 256/);
    expect(passwordPolicyError(' senha-com-espaco', ' senha-com-espaco')).toMatch(/espaços/);
    expect(passwordPolicyError('senha-valida-123', 'senha-valida-124')).toBe('A confirmação não confere com a senha.');
  });

  it('nunca inclui a senha na mensagem', () => {
    const secret = 'segredo-nao-exibir';
    for (const [p, c] of [[secret, `${secret}x`], [` ${secret}`, ` ${secret}`]]) expect(passwordPolicyError(p!, c!)).not.toContain(secret);
  });
});
