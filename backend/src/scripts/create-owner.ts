/**
 * Creates the FIRST OWNER account. There is no public admin sign-up.
 *
 *   npm run build
 *   npm run owner:create -- --login <login> --name "<Full name>"
 *
 * - Refuses if any OWNER already exists (serialized with an advisory lock).
 * - No default password: it is typed twice with hidden input on a terminal,
 *   or read from the first line of stdin when piped (never from argv/env,
 *   which leak into shell history and process listings).
 * - Stores only the Argon2id hash. Prints only id and login.
 */
import { createInterface } from 'node:readline';
import { db } from '../prisma/db.js';
import { normalizeLogin } from '../auth/auth.types.js';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, PasswordService } from '../auth/password.service.js';

const OWNER_BOOTSTRAP_LOCK = 7_400_101; // arbitrary app-wide advisory lock id

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const muted = rl as unknown as { _writeToOutput: (s: string) => void };
    const original = muted._writeToOutput.bind(rl);
    muted._writeToOutput = (s: string) => {
      if (s.includes(question)) original(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) {
    const first = await promptHidden('Senha do OWNER: ');
    const second = await promptHidden('Confirme a senha: ');
    if (first !== second) throw new Error('As senhas não conferem.');
    return first;
  }
  let data = '';
  for await (const chunk of process.stdin) data += String(chunk);
  return data.split(/\r?\n/)[0] ?? '';
}

function validate(login: string | undefined, name: string | undefined, password: string): asserts login is string {
  if (!login || !/^[a-z0-9._-]{3,64}$/.test(login)) {
    throw new Error('--login obrigatório: 3-64 caracteres [a-z0-9._-].');
  }
  if (!name || name.trim().length < 2 || name.length > 120) throw new Error('--name obrigatório (2-120 caracteres).');
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`A senha deve ter entre ${PASSWORD_MIN_LENGTH} e ${PASSWORD_MAX_LENGTH} caracteres.`);
  }
  if (password.trim() !== password) throw new Error('A senha não pode começar nem terminar com espaços.');
}

async function main(): Promise<void> {
  const rawLogin = arg('login');
  const login = rawLogin ? normalizeLogin(rawLogin) : undefined;
  const name = arg('name')?.trim();

  const password = await readPassword();
  validate(login, name, password);
  const passwordHash = await new PasswordService().hash(password);

  const created = await db.transaction(async (tx) => {
    await tx.execute(tx.raw.sql`SELECT pg_advisory_xact_lock(${OWNER_BOOTSTRAP_LOCK})`.affectedCount().build());
    if (await tx.orm.public.User.where({ role: 'OWNER' }).first()) {
      throw new Error('Já existe um OWNER. Novos usuários devem ser criados por um OWNER autenticado.');
    }
    if (await tx.orm.public.User.where({ login }).first()) throw new Error('Login já utilizado.');
    return tx.orm.public.User.create({ login, name: name!, passwordHash, role: 'OWNER', active: true });
  });

  console.log(`OWNER criado: id=${created.id} login=${created.login}`);
}

try {
  await main();
} catch (e) {
  console.error(`Falha: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
