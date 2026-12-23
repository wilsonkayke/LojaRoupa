import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config.js';
import { CatalogDb } from '../shared/catalog-db.js';
import { EXPIRY_BATCH, ReservationService } from './reservation.service.js';

/** Upper bound of batches per run, so one run never monopolizes the process. */
const MAX_BATCHES_PER_RUN = 20;

/**
 * Periodic expiration of overdue reservations (every 30 s by default).
 *
 * - The source of truth is the database (StockReservation.expiresAt vs the
 *   PostgreSQL clock): nothing is kept in memory, so overdue reservations are
 *   recovered by the first run after a restart (it runs at bootstrap).
 * - Each batch is one short transaction (never open during the 30 minutes).
 * - Several instances can run concurrently: orders are claimed with
 *   FOR UPDATE SKIP LOCKED, so each order is expired by exactly one of them
 *   and the others skip it; transitions are conditional (no double release).
 * - Within one instance a run never overlaps the previous one.
 * Acceptance refuses overdue reservations by itself, and stock operations
 * expire overdue reservations of their SKUs in-transaction, so correctness
 * never depends on this job's timing.
 */
@Injectable()
export class ReservationExpiryJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('ReservationExpiry');
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(ReservationService) private readonly reservations: ReservationService,
  ) {}

  onApplicationBootstrap() {
    const ms = this.config.reservationExpiry.intervalMs;
    if (!ms) return;
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), ms);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  /** Expires every overdue order now (batched). Concurrent calls in this process share the same run. */
  runOnce(): Promise<number> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<number> {
    let total = 0;
    try {
      for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
        const { expiredOrders } = await this.db.run((tx) => this.reservations.expireOverdue(tx, { limit: EXPIRY_BATCH }));
        total += expiredOrders.length;
        if (expiredOrders.length < EXPIRY_BATCH) break;
      }
      if (total) this.logger.log(`${total} pedido(s) com reservas vencidas expirado(s).`);
    } catch (e) {
      this.logger.error(`Falha ao expirar reservas: ${(e as Error).message}`);
    }
    return total;
  }
}
