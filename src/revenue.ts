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

export class RevenueEngine {
  public revenueEntries: RevenueEntry[] = [];
  public totalRevenue = 0;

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

    const entry: RevenueEntry = {
      id: `aff_${Math.floor(Date.now() / 1000)}`,
      stream: RevenueStream.AFFILIATE,
      source: category,
      amount: commission,
      currency: "USD",
      timestamp: new Date(),
      metadata: {
        clicks,
        conversions: actualConversions,
        category,
        avg_order: cat.avg_order,
        commission_rate: cat.commission_rate,
      },
    };
    this.recordRevenue(entry);
    return entry;
  }

  generateProductRevenue(productName?: string, quantity = 1): RevenueEntry {
    const product = productName
      ? this.digitalProducts.find((p) => p.name === productName) || this.digitalProducts[0]
      : this.digitalProducts[randInt(0, this.digitalProducts.length - 1)];

    const entry: RevenueEntry = {
      id: `prod_${Math.floor(Date.now() / 1000)}`,
      stream: RevenueStream.DIGITAL_PRODUCTS,
      source: product.name,
      amount: product.price * quantity,
      currency: "USD",
      timestamp: new Date(),
      metadata: { product: product.name, quantity, price: product.price },
    };
    this.recordRevenue(entry);
    return entry;
  }

  generateServiceRevenue(serviceName?: string): RevenueEntry {
    const service = serviceName
      ? this.services.find((s) => s.name === serviceName) || this.services[0]
      : this.services[randInt(0, this.services.length - 1)];

    const entry: RevenueEntry = {
      id: `serv_${Math.floor(Date.now() / 1000)}`,
      stream: RevenueStream.SERVICES,
      source: service.name,
      amount: service.price,
      currency: "USD",
      timestamp: new Date(),
      metadata: { service: service.name, delivery: service.delivery },
    };
    this.recordRevenue(entry);
    return entry;
  }

  generateAdRevenue(impressions = 0, clicks = 0): RevenueEntry {
    const imp = impressions <= 0 && clicks <= 0 ? randInt(10000, 100000) : impressions;
    const clk = impressions <= 0 && clicks <= 0 ? Math.floor(imp * 0.01) : clicks;
    const cpm = 10;
    const cpc = 0.5 + Math.random() * 1.5;
    const revenue = (imp / 1000) * cpm + clk * cpc;

    const entry: RevenueEntry = {
      id: `ad_${Math.floor(Date.now() / 1000)}`,
      stream: RevenueStream.ADS,
      source: "display_ads",
      amount: revenue,
      currency: "USD",
      timestamp: new Date(),
      metadata: { impressions: imp, clicks: clk, cpm, cpc },
    };
    this.recordRevenue(entry);
    return entry;
  }

  generateSubscriptionRevenue(subscribers = 0, tier = "Pro"): RevenueEntry {
    const tierObj = this.subscriptionTiers.find((t) => t.name === tier);
    const price = tierObj?.price ?? 29.99;
    const subs = subscribers > 0 ? subscribers : randInt(10, 100);

    const entry: RevenueEntry = {
      id: `sub_${Math.floor(Date.now() / 1000)}`,
      stream: RevenueStream.SUBSCRIPTIONS,
      source: `${tier} subscription`,
      amount: subs * price,
      currency: "USD",
      timestamp: new Date(),
      metadata: { tier, subscribers: subs, price },
    };
    this.recordRevenue(entry);
    return entry;
  }

  private recordRevenue(entry: RevenueEntry): void {
    this.revenueEntries.push(entry);
    this.totalRevenue += entry.amount;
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
}

let _revenueEngine: RevenueEngine | null = null;

export function getRevenueEngine(): RevenueEngine {
  if (!_revenueEngine) {
    _revenueEngine = new RevenueEngine();
  }
  return _revenueEngine;
}
