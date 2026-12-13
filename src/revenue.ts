import { getPersistence, isPromise } from "./persistence.js";
import type { PersistedRevenueEntry } from "./persistence.js";

export enum RevenueStream {
  AFFILIATE = "affiliate",
  DIGITAL_PRODUCTS = "digital_products",
  SERVICES = "services",
  ADS = "advertising",
  SUBSCRIPTIONS = "subscriptions",
  TRADING = "trading",
  REFERRALS = "referrals",
}

export interface RevenueEntry {
  id: string;
  stream: string;
  source: string;
  amount: number;
  currency: string;
  timestamp: Date;
  metadata: Record<string, unknown>;
}

export interface RevenueReport {
  period: string;
  start_date: Date;
  end_date: Date;
  total_revenue: number;
  by_stream: Record<string, number>;
  by_source: Record<string, number>;
  transactions: RevenueEntry[];
  growth_rate: number;
  projections: Record<string, number>;
}

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function safeJsonParse<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export class RevenueEngine {
  public revenueEntries: RevenueEntry[] = [];
  public totalRevenue = 0;

  constructor() {
    this.loadFromPersistence();
  }

  private loadFromPersistence(): void {
    try {
      const result = getPersistence().loadRevenueEntries();
      const apply = (rows: PersistedRevenueEntry[]) => {
        this.revenueEntries = rows.map((row) => ({
          id: row.id,
          stream: row.stream,
          source: row.source,
          amount: row.amount,
          currency: row.currency,
          timestamp: new Date(row.timestamp),
          metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
        }));
        this.totalRevenue = this.revenueEntries.reduce((sum, e) => sum + e.amount, 0);
      };
      if (isPromise(result)) {
        void result.then(apply).catch((err) => {
          console.warn("[RevenueEngine] Could not load persisted entries:", err);
        });
        return;
      }
      apply(result);
    } catch (err) {
      console.warn("[RevenueEngine] Could not load persisted entries:", err);
    }
  }

  private persistEntry(entry: RevenueEntry): void {
    try {
      const r = getPersistence().saveRevenueEntry({
        id: entry.id,
        stream: entry.stream,
        source: entry.source,
        amount: entry.amount,
        currency: entry.currency,
        timestamp: entry.timestamp.toISOString(),
        metadata_json: JSON.stringify(entry.metadata || {}),
      });
      if (isPromise(r)) void r.catch((err) => console.warn("[RevenueEngine] Could not persist revenue entry:", err));
    } catch (err) {
      console.warn("[RevenueEngine] Could not persist revenue entry:", err);
    }
  }

  private affiliateCategories: Record<string, { commission_rate: number; avg_order: number }> = {
    technology: { commission_rate: 0.1, avg_order: 150 },
    software: { commission_rate: 0.3, avg_order: 50 },
    courses: { commission_rate: 0.4, avg_order: 200 },
    services: { commission_rate: 0.25, avg_order: 500 },
  };

  private digitalProducts = [
    { name: "E-Book Bundle", price: 9.99, cost: 0 },
    { name: "Template Pack", price: 19.99, cost: 0 },
    { name: "Mini Course", price: 47.0, cost: 5 },
    { name: "Premium Course", price: 197.0, cost: 15 },
    { name: "Coaching Program", price: 997.0, cost: 50 },
  ];

  private services = [
    { name: "Consulting (1hr)", price: 150, delivery: "async" },
    { name: "Strategy Session", price: 497, delivery: "live" },
    { name: "Done-For-You Setup", price: 997, delivery: "async" },
    { name: "Agency Package", price: 2997, delivery: "hybrid" },
  ];

  private subscriptionTiers = [
    { name: "Basic", price: 9.99, features: ["access", "support"] },
    { name: "Pro", price: 29.99, features: ["everything", "priority"] },
    { name: "VIP", price: 99.99, features: ["everything", "1on1", "custom"] },
  ];

  /** Record a real (or explicitly simulated) revenue entry. This is the canonical ledger. */
  record(entry: {
    stream: string;
    source: string;
    amount: number;
    currency?: string;
    timestamp?: Date;
    metadata?: Record<string, unknown>;
    id?: string;
  }): RevenueEntry {
    const amount = Number(entry.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error(`Invalid revenue amount: ${entry.amount}`);
    }
    const full: RevenueEntry = {
      id: entry.id || makeId("rev"),
      stream: entry.stream,
      source: entry.source,
      amount,
      currency: entry.currency || "USD",
      timestamp: entry.timestamp || new Date(),
      metadata: entry.metadata || {},
    };
    this.revenueEntries.push(full);
    this.totalRevenue += full.amount;
    this.persistEntry(full);
    return full;
  }

  getRevenueForWindow(windowMs: number, now = Date.now()): number {
    const cutoff = now - windowMs;
    let total = 0;
    for (const entry of this.revenueEntries) {
      const ts = entry.timestamp.getTime();
      if (ts >= cutoff && ts <= now) {
        total += entry.amount;
      }
    }
    return total;
  }

  getTotals(now = Date.now()): { daily: number; weekly: number; monthly: number; total: number } {
    return {
      daily: this.getRevenueForWindow(24 * 60 * 60 * 1000, now),
      weekly: this.getRevenueForWindow(7 * 24 * 60 * 60 * 1000, now),
      monthly: this.getRevenueForWindow(30 * 24 * 60 * 60 * 1000, now),
      total: this.totalRevenue,
    };
  }

  generateAffiliateRevenue(
    clicks = 0,
    conversions = 0,
    category = "technology"
  ): RevenueEntry {
    const actualConversions = conversions > 0 ? conversions : Math.floor(clicks * 0.02);
    const cat = this.affiliateCategories[category] || {
      commission_rate: 0.1,
      avg_order: 100,
    };
    const commission = actualConversions * cat.avg_order * cat.commission_rate;

    return this.record({
      id: makeId("aff"),
      stream: RevenueStream.AFFILIATE,
      source: category,
      amount: commission,
      metadata: {
        clicks,
        conversions: actualConversions,
        category,
        avg_order: cat.avg_order,
        commission_rate: cat.commission_rate,
        simulated: true,
      },
    });
  }

  generateProductRevenue(productName?: string, quantity = 1): RevenueEntry {
    const product = productName
      ? this.digitalProducts.find((p) => p.name === productName) || this.digitalProducts[0]
      : this.digitalProducts[randInt(0, this.digitalProducts.length - 1)];

    return this.record({
      id: makeId("prod"),
      stream: RevenueStream.DIGITAL_PRODUCTS,
      source: product.name,
      amount: product.price * quantity,
      metadata: { product: product.name, quantity, price: product.price, simulated: true },
    });
  }

  generateServiceRevenue(serviceName?: string): RevenueEntry {
    const service = serviceName
      ? this.services.find((s) => s.name === serviceName) || this.services[0]
      : this.services[randInt(0, this.services.length - 1)];

    return this.record({
      id: makeId("serv"),
      stream: RevenueStream.SERVICES,
      source: service.name,
      amount: service.price,
      metadata: { service: service.name, delivery: service.delivery, simulated: true },
    });
  }

  generateAdRevenue(impressions = 0, clicks = 0): RevenueEntry {
    const imp = impressions <= 0 && clicks <= 0 ? randInt(10000, 100000) : impressions;
    const clk = impressions <= 0 && clicks <= 0 ? Math.floor(imp * 0.01) : clicks;
    const cpm = 10;
    const cpc = 0.5 + Math.random() * 1.5;
    const revenue = (imp / 1000) * cpm + clk * cpc;

    return this.record({
      id: makeId("ad"),
      stream: RevenueStream.ADS,
      source: "display_ads",
      amount: revenue,
      metadata: { impressions: imp, clicks: clk, cpm, cpc, simulated: true },
    });
  }

  generateSubscriptionRevenue(subscribers = 0, tier = "Pro"): RevenueEntry {
    const tierObj = this.subscriptionTiers.find((t) => t.name === tier);
    const price = tierObj?.price ?? 29.99;
    const subs = subscribers > 0 ? subscribers : randInt(10, 100);

    return this.record({
      id: makeId("sub"),
      stream: RevenueStream.SUBSCRIPTIONS,
      source: `${tier} subscription`,
      amount: subs * price,
      metadata: { tier, subscribers: subs, price, simulated: true },
    });
  }

  getRevenueReport(period = "daily", days = 30): RevenueReport {
    const now = new Date();
    const periodDays =
      period === "daily" ? 1 : period === "weekly" ? 7 : period === "monthly" ? 30 : days;
    const startDate = new Date(now.getTime() - periodDays * 86400 * 1000);
    const prevStart = new Date(startDate.getTime() - days * 86400 * 1000);

    const filtered = this.revenueEntries.filter((e) => e.timestamp >= startDate);
    const total = filtered.reduce((sum, e) => sum + e.amount, 0);

    const byStream: Record<string, number> = {};
    const bySource: Record<string, number> = {};
    for (const entry of filtered) {
      byStream[entry.stream] = (byStream[entry.stream] || 0) + entry.amount;
      bySource[entry.source] = (bySource[entry.source] || 0) + entry.amount;
    }

    const previousPeriod = this.revenueEntries
      .filter((e) => e.timestamp >= prevStart && e.timestamp < startDate)
      .reduce((sum, e) => sum + e.amount, 0);
    const growthRate =
      previousPeriod > 0 ? ((total - previousPeriod) / previousPeriod) * 100 : 0;

    const dailyAvg = days > 0 ? total / days : 0;
    return {
      period,
      start_date: startDate,
      end_date: now,
      total_revenue: total,
      by_stream: byStream,
      by_source: bySource,
      transactions: filtered,
      growth_rate: growthRate,
      projections: {
        weekly_projection: dailyAvg * 7,
        monthly_projection: dailyAvg * 30,
        yearly_projection: dailyAvg * 365,
      },
    };
  }

  getStreamPerformance(): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = {};
    for (const stream of Object.values(RevenueStream)) {
      const matching = this.revenueEntries.filter((e) => e.stream === stream);
      const streamTotal = matching.reduce((sum, e) => sum + e.amount, 0);
      out[stream] = {
        revenue: streamTotal,
        percentage: this.totalRevenue > 0 ? (streamTotal / this.totalRevenue) * 100 : 0,
        transactions: matching.length,
      };
    }
    return out;
  }

  optimizePricing(): Array<Record<string, unknown>> {
    const suggestions: Array<Record<string, unknown>> = [];
    for (const product of this.digitalProducts) {
      if (product.price < 50) {
        suggestions.push({
          type: "price_increase",
          product: product.name,
          current_price: product.price,
          suggested_price: Math.round(product.price * 1.15 * 100) / 100,
          reason: "Low price point, potential for 15% increase",
        });
      }
    }
    return suggestions;
  }

  reset(): void {
    this.revenueEntries = [];
    this.totalRevenue = 0;
  }
}

let _revenueEngine: RevenueEngine | null = null;

export function getRevenueEngine(): RevenueEngine {
  if (!_revenueEngine) {
    _revenueEngine = new RevenueEngine();
  }
  return _revenueEngine;
}

export function resetRevenueEngineForTests(): void {
  _revenueEngine = null;
}
