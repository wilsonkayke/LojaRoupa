#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/29594fd1c40c66dbc285d986a50724ae6e2ea84d167d5dd9f2e7a9e1c6a63958/contract';
import startContract from '../../snapshots/29594fd1c40c66dbc285d986a50724ae6e2ea84d167d5dd9f2e7a9e1c6a63958/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/44a2bc79c055a69f39a126403e1683067aae3e293a0b4380bf922ee4bc758a51/contract';
import endContract from '../../snapshots/44a2bc79c055a69f39a126403e1683067aae3e293a0b4380bf922ee4bc758a51/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Payment',
        constraint: 'payment_external_id_valid_f04f1317',
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Payment',
        constraint: 'payment_external_id_valid_225e99bd',
        expression: sql`"externalId" IS NULL OR ("method" <> 'CASH' AND btrim("externalId") <> '' AND char_length("externalId") <= 60 AND ("externalId" !~ '[0-9]{13,}' OR ("method" = 'PIX' AND "externalId" ~ '^E[0-9A-Z]{8}(20[2-9][0-9]((0[13578]|1[02])(0[1-9]|[12][0-9]|3[01])|(0[469]|11)(0[1-9]|[12][0-9]|30)|02(0[1-9]|1[0-9]|2[0-8]))|20(2[048]|[468][048]|[3579][26])0229)([01][0-9]|2[0-3])[0-5][0-9][a-zA-Z0-9]{11}$')))`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
