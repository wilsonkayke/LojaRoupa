import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Tx } from '../../prisma/db-types.js';
import { affected, CatalogDb, opt } from '../shared/catalog-db.js';
import { rethrowCatalogDbError } from '../shared/db-errors.js';
import { collapseSpaces } from '../shared/normalize.js';

export interface CategoryView {
  id: number;
  name: string;
  active: boolean;
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

const NAME_TAKEN = { code: 'CATEGORY_NAME_TAKEN', message: 'Já existe uma categoria com este nome.' };

@Injectable()
export class CategoriesService {
  constructor(@Inject(CatalogDb) private readonly catalog: CatalogDb) {}

  list(opts: { search?: string; status: 'active' | 'inactive' | 'all' }): Promise<CategoryView[]> {
    const search = opts.search ? `%${opts.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    return this.catalog.run((tx) =>
      this.select(
        tx,
        tx.raw.sql`(${opts.status} = 'all' OR c.active = (${opts.status} = 'active'))
          AND (${opt(search, 'pg/text@1')}::text IS NULL OR c.name ILIKE ${opt(search, 'pg/text@1')}::text)`.returns('pg/bool@1'),
      ),
    );
  }

  async get(id: number, activeOnly: boolean): Promise<CategoryView> {
    const [row] = await this.catalog.run((tx) =>
      this.select(tx, tx.raw.sql`c.id = ${id} AND (${!activeOnly} OR c.active)`.returns('pg/bool@1')),
    );
    if (!row) throw new NotFoundException('Categoria não encontrada.');
    return row;
  }

  async create(rawName: string): Promise<CategoryView> {
    const name = collapseSpaces(rawName);
    const id = await this.catalog.run(async (tx) => {
      await this.lockNames(tx);
      await this.assertNameFree(tx, name, null);
      try {
        const rows = await tx.query(
          tx.raw.sql`INSERT INTO "Category"(name) VALUES (${name}) RETURNING id`.returnsRow({ id: 'pg/int4@1' }).build(),
        );
        return rows[0]!.id;
      } catch (e) {
        rethrowCatalogDbError(e);
      }
    });
    return this.get(id, false);
  }

  async rename(id: number, rawName: string): Promise<CategoryView> {
    const name = collapseSpaces(rawName);
    await this.catalog.run(async (tx) => {
      await this.lockNames(tx);
      await this.assertNameFree(tx, name, id);
      try {
        const n = await affected(tx.execute(
          tx.raw.sql`UPDATE "Category" SET name = ${name}, "updatedAt" = now() WHERE id = ${id}`.affectedCount().build(),
        ));
        if (!n) throw new NotFoundException('Categoria não encontrada.');
      } catch (e) {
        rethrowCatalogDbError(e);
      }
    });
    return this.get(id, false);
  }

  /** Soft state only: links to products (and history) are preserved. */
  async setActive(id: number, active: boolean): Promise<CategoryView> {
    await this.catalog.run(async (tx) => {
      const n = await affected(tx.execute(
        tx.raw.sql`UPDATE "Category" SET active = ${active}, "updatedAt" = now() WHERE id = ${id}`.affectedCount().build(),
      ));
      if (!n) throw new NotFoundException('Categoria não encontrada.');
    });
    return this.get(id, false);
  }

  /**
   * Serializes name changes: with the lock held, the case-insensitive check
   * below cannot race with another create/rename. The exact-name unique
   * constraint remains the last line of defense.
   */
  private async lockNames(tx: Tx) {
    await tx.query(
      tx.raw.sql`SELECT 1::int AS ok FROM pg_advisory_xact_lock(hashtext('lojaroupa:category-name'))`.returnsRow({ ok: 'pg/int4@1' }).build(),
    );
  }

  private async assertNameFree(tx: Tx, name: string, exceptId: number | null) {
    const rows = await tx.query(
      tx.raw.sql`SELECT id FROM "Category" WHERE lower(name) = lower(${name}) AND (${opt(exceptId, 'pg/int4@1')}::int IS NULL OR id <> ${opt(exceptId, 'pg/int4@1')}::int) LIMIT 1`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    if (rows.length) throw new ConflictException(NAME_TAKEN);
  }

  private async select(tx: Tx, where: ReturnType<ReturnType<Tx['raw']['sql']>['returns']>): Promise<CategoryView[]> {
    const rows = await tx.query(
      tx.raw.sql`SELECT c.id, c.name, c.active,
            (SELECT count(*) FROM "ProductCategory" pc WHERE pc."categoryId" = c.id AND pc."removedAt" IS NULL)::int AS "productCount",
            c."createdAt", c."updatedAt"
          FROM "Category" c WHERE ${where} ORDER BY lower(c.name), c.id`
        .returnsRow({
          id: 'pg/int4@1',
          name: 'pg/text@1',
          active: 'pg/bool@1',
          productCount: 'pg/int4@1',
          createdAt: 'pg/timestamptz-date@1',
          updatedAt: 'pg/timestamptz-date@1',
        })
        .build(),
    );
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() }));
  }
}
