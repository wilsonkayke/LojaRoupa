import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PasswordService } from '../auth/password.service.js';
import { CatalogDb } from '../catalog/shared/catalog-db.js';
import { pgFailure } from '../catalog/shared/db-errors.js';
import { collapseSpaces } from '../catalog/shared/normalize.js';
import { NAME_MAX_LENGTH, type CreateEmployeeDto, type EmployeeRole, type ListEmployeesQuery, type UpdateEmployeeDto } from './employees.dto.js';
import { EmployeesRepository, type EmployeeRow } from './employees.repository.js';
import { passwordPolicyError } from './password-policy.js';

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });

/** The only shape sent to the client (no passwordHash: it is never even read). */
export interface Employee {
  id: number;
  name: string;
  login: string;
  role: EmployeeRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  version: string;
}

/**
 * Staff management (OWNER only; see EmployeesController). Accounts are
 * MANAGER or SELLER: an OWNER is never created, promoted, demoted,
 * deactivated nor has its password reset here — the repository writes also
 * refuse OWNER rows, so a bug above cannot bypass it. Users are never
 * deleted: sales, stock movements, reservations and held sales keep their
 * links (foreign keys are ON DELETE RESTRICT).
 *
 * Every change moves User."updatedAt" forward, which revokes every session
 * the employee had (the session stamp — see AuthService.authenticate):
 * profile changes cannot leave old privileges alive, a deactivated user is
 * refused at the next request, and reactivating does not bring old sessions
 * back. Editing only the name also ends the sessions (documented trade-off
 * of the stamp design, docs/AUTH.md).
 */
@Injectable()
export class EmployeesService {
  constructor(
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(EmployeesRepository) private readonly repo: EmployeesRepository,
    @Inject(PasswordService) private readonly passwords: PasswordService,
  ) {}

  list(q: ListEmployeesQuery) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    return this.db.run(async (tx) => {
      const { items, total } = await this.repo.list(tx, {
          search: q.search || null,
          role: q.role && q.role !== 'all' ? q.role : null,
          active: q.status === 'active' ? true : q.status === 'inactive' ? false : null,
          page,
        pageSize,
      });
      const stats = await this.repo.stats(tx);
      return { items: items.map(toEmployee), total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), stats };
    });
  }

  get(id: number) {
    return this.db.run(async (tx) => toEmployee(this.employeeOnly(await this.repo.find(tx, id))));
  }

  async create(dto: CreateEmployeeDto) {
    const name = this.name(dto.name);
    this.password(dto.password, dto.passwordConfirmation);
    // Hash outside the transaction: Argon2id is deliberately slow.
    const passwordHash = await this.passwords.hash(dto.password);
    return this.db.run(async (tx) => {
      if (await this.repo.loginTaken(tx, dto.login, null)) throw this.loginTaken();
      const id = await this.uniqueLogin(() => this.repo.insert(tx, { name, login: dto.login, role: dto.role, passwordHash }));
      return toEmployee((await this.repo.find(tx, id))!);
    });
  }

  update(id: number, dto: UpdateEmployeeDto) {
    const name = this.name(dto.name);
    return this.db.run(async (tx) => {
      const current = this.employeeOnly(await this.repo.lock(tx, id));
      this.sameVersion(current, dto.version);
      if (current.role !== dto.role && dto.confirmRoleChange !== true) {
        throw bad('ROLE_CHANGE_UNCONFIRMED', 'Confirme a mudança de perfil: as sessões abertas do funcionário serão encerradas.');
      }
      if (current.name === name && current.login === dto.login && current.role === dto.role) return toEmployee(current);
      if (current.login !== dto.login && (await this.repo.loginTaken(tx, dto.login, id))) throw this.loginTaken();
      await this.uniqueLogin(() => this.write(this.repo.update(tx, id, dto.version, { name, login: dto.login, role: dto.role })));
      return toEmployee((await this.repo.find(tx, id))!);
    });
  }

  setActive(id: number, active: boolean, version: string) {
    return this.db.run(async (tx) => {
      const current = this.employeeOnly(await this.repo.lock(tx, id));
      this.sameVersion(current, version);
      if (current.active === active) return toEmployee(current);
      await this.write(this.repo.setActive(tx, id, version, active));
      return toEmployee((await this.repo.find(tx, id))!);
    });
  }

  async resetPassword(id: number, password: string, confirmation: string) {
    this.password(password, confirmation);
    // Refuse before hashing (no work for a protected or missing account).
    await this.db.run(async (tx) => this.employeeOnly(await this.repo.find(tx, id)));
    const passwordHash = await this.passwords.hash(password);
    return this.db.run(async (tx) => {
      this.employeeOnly(await this.repo.lock(tx, id));
      await this.write(this.repo.setPassword(tx, id, passwordHash));
      // No password, old or new, is ever returned.
      return toEmployee((await this.repo.find(tx, id))!);
    });
  }

  // --------------------------------------------------------------- helpers

  /** Missing → 404; OWNER → 403. Only MANAGER and SELLER are managed here. */
  private employeeOnly(row: EmployeeRow | null): EmployeeRow & { role: EmployeeRole } {
    if (!row) throw new NotFoundException({ code: 'EMPLOYEE_NOT_FOUND', message: 'Funcionário não encontrado.' });
    if (row.role !== 'MANAGER' && row.role !== 'SELLER') {
      throw new ForbiddenException({
        code: 'OWNER_PROTECTED',
        message: 'A conta do proprietário é protegida e não pode ser alterada pela gestão de funcionários.',
      });
    }
    return row as EmployeeRow & { role: EmployeeRole };
  }

  private sameVersion(current: EmployeeRow, version: string) {
    if (current.version !== version) throw this.stale();
  }

  private async write(p: Promise<boolean>) {
    if (!(await p)) throw this.stale();
  }

  private stale() {
    return conflict('EMPLOYEE_STALE', 'Este cadastro foi alterado por outra pessoa enquanto você editava. Recarregue para ver os dados atuais.');
  }

  private name(raw: string): string {
    const name = collapseSpaces(raw);
    if (name.length < 2) throw bad('INVALID_NAME', 'Informe o nome completo (pelo menos 2 caracteres).');
    if (name.length > NAME_MAX_LENGTH) throw bad('INVALID_NAME', `O nome deve ter no máximo ${NAME_MAX_LENGTH} caracteres.`);
    return name;
  }

  private password(password: string, confirmation: string) {
    const error = passwordPolicyError(password, confirmation);
    if (error) throw bad(password === confirmation ? 'INVALID_PASSWORD' : 'PASSWORD_MISMATCH', error);
  }

  private loginTaken() {
    return conflict('LOGIN_TAKEN', 'Este login já está em uso. Escolha outro.');
  }

  /** The unique index is the final authority (two concurrent requests with the same login). */
  private async uniqueLogin<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const f = pgFailure(e);
      if (f?.sqlState === '23505' && f.constraint.startsWith('User_login')) throw this.loginTaken();
      throw e;
    }
  }
}

function toEmployee(r: EmployeeRow): Employee {
  return { id: r.id, name: r.name, login: r.login, role: r.role as EmployeeRole, active: r.active, createdAt: r.createdAt, updatedAt: r.updatedAt, version: r.version };
}
