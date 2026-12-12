import { Prisma } from "@prisma/client";
import { PriceRepository } from "../../../application/ports/price-repository.js";
import { databaseUnavailable } from "../../../domain/errors.js";
import { HistoryPage, HistoryQuery, PriceCoverage, PriceDimensions, PriceObservation } from "../../../domain/price.js";
import { equivalentUnits } from "../../../domain/price-unit.js";
import { prisma } from "../../../db/client.js";

interface RawPriceRow {
  id: bigint;
  date: Date;
  commodity_id: number;
  commodity_name: string;
  commodity_category: string;
  commodity_unit: string | null;
  market_id: number;
  market_name: string;
  district: string | null;
  province: string | null;
  price_low: number | null;
  price_high: number | null;
  price_avg: number;
  source_id: string;
  source_pdf: string;
  price_type: string;
  unit: string;
}

function where(query: PriceDimensions & Partial<HistoryQuery>): Prisma.Sql {
  const conditions: Prisma.Sql[] = [Prisma.sql`p.commodity_id = ${query.commodityId}`];
  if (query.marketId !== undefined) conditions.push(Prisma.sql`p.market_id = ${query.marketId}`);
  if (query.sourceId) conditions.push(Prisma.sql`p.source_id = ${query.sourceId}`);
  if (query.priceType) conditions.push(Prisma.sql`p.price_type = ${query.priceType}`);
  if (query.unit) conditions.push(Prisma.sql`p.unit IN (${Prisma.join(equivalentUnits(query.unit))})`);
  if (query.date) conditions.push(Prisma.sql`p.date <= ${query.date}::date`);
  if (query.startDate) conditions.push(Prisma.sql`p.date >= ${query.startDate}::date`);
  if (query.endDate) conditions.push(Prisma.sql`p.date <= ${query.endDate}::date`);
  if (query.cursor) conditions.push(Prisma.sql`(p.date, p.id) < (${query.cursor.date}::date, ${BigInt(query.cursor.id)})`);
  return Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}`;
}

const projection = Prisma.sql`
  p.id, p.date, p.commodity_id, c.name AS commodity_name, c.category AS commodity_category,
  c.unit AS commodity_unit, p.market_id, m.name AS market_name, m.district, m.province,
  p.price_low, p.price_high, p.price_avg, p.source_id, p.source_pdf, p.price_type, p.unit`;

function map(row: RawPriceRow): PriceObservation {
  return {
    id: row.id.toString(),
    date: row.date.toISOString().slice(0, 10),
    commodity: { id: row.commodity_id, name: row.commodity_name, category: row.commodity_category, unit: row.commodity_unit },
    market: { id: row.market_id, name: row.market_name, district: row.district, province: row.province },
    priceLow: row.price_low,
    priceHigh: row.price_high,
    priceAverage: row.price_avg,
    sourceId: row.source_id,
    sourcePdf: row.source_pdf,
    priceType: row.price_type,
    unit: row.unit,
  };
}

export class PrismaPriceRepository implements PriceRepository {
  public async latest(query: PriceDimensions): Promise<PriceObservation[]> {
    try {
      const rows = await prisma.$queryRaw<RawPriceRow[]>(Prisma.sql`
        SELECT ${projection} FROM public.price p
        JOIN public.commodity c ON c.id = p.commodity_id JOIN public.market m ON m.id = p.market_id
        ${where(query)} ORDER BY p.date DESC, p.id DESC LIMIT 100`);
      if (!rows.length) return [];
      const date = rows[0].date.toISOString().slice(0, 10);
      return rows.filter((row) => row.date.toISOString().slice(0, 10) === date).map(map);
    } catch (error) { throw databaseUnavailable(error); }
  }

  public async history(query: HistoryQuery): Promise<HistoryPage> {
    const limit = Math.max(1, Math.min(query.limit, 500));
    try {
      const rows = await prisma.$queryRaw<RawPriceRow[]>(Prisma.sql`
        SELECT ${projection} FROM public.price p
        JOIN public.commodity c ON c.id = p.commodity_id JOIN public.market m ON m.id = p.market_id
        ${where(query)} ORDER BY p.date DESC, p.id DESC LIMIT ${limit + 1}`);
      const pageRows = rows.slice(0, limit).map(map);
      const last = pageRows.at(-1);
      return { rows: pageRows, nextCursor: rows.length > limit && last ? { date: last.date, id: last.id } : undefined };
    } catch (error) { throw databaseUnavailable(error); }
  }

  public async coverage(query: PriceDimensions): Promise<PriceCoverage> {
    try {
      const [row] = await prisma.$queryRaw<Array<{ count: bigint; earliest: Date | null; latest: Date | null }>>(Prisma.sql`
        SELECT count(*) AS count, min(p.date) AS earliest, max(p.date) AS latest FROM public.price p ${where(query)}`);
      return {
        recordCount: Number(row?.count ?? 0),
        earliestDate: row?.earliest?.toISOString().slice(0, 10),
        latestDate: row?.latest?.toISOString().slice(0, 10),
      };
    } catch (error) { throw databaseUnavailable(error); }
  }
}
