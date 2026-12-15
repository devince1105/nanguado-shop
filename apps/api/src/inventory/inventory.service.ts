import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { orderItems, products, type OrderItem, type Product, type SelectedVariant, type Tx } from "@repo/db";
import { asc, eq, inArray } from "drizzle-orm";

export type StockLine = { productId: string; quantity: number; selectedVariant: SelectedVariant | null };

const tracksVariants = (p: Product) => p.variants?.length > 0 && Object.keys(p.variantStock ?? {}).length > 0;
export const variantKey = (p: Product, v: SelectedVariant | null | undefined) =>
  (p.variants ?? []).map((spec) => v?.[spec.name] ?? "").join(" / ");

/** 庫存異動唯一入口：一律在交易中鎖定商品列，避免並行超賣 */
@Injectable()
export class InventoryService {
  /** 依 id 排序加鎖，避免多筆訂單互相等待造成死結 */
  async lock(tx: Tx, productIds: string[]): Promise<Map<string, Product>> {
    const ids = [...new Set(productIds)];
    if (!ids.length) return new Map();
    const rows = await tx.select().from(products).where(inArray(products.id, ids)).orderBy(asc(products.id)).for("update");
    return new Map(rows.map((p) => [p.id, p]));
  }

  /** 檢查規格是否為商品實際提供的選項，並去除多餘欄位 */
  normalizeVariant(product: Product, selected: SelectedVariant | null | undefined): SelectedVariant | null {
    if (!product.variants?.length) return null;
    const result: SelectedVariant = {};
    for (const { name, options } of product.variants) {
      const value = selected?.[name];
      if (typeof value !== "string" || !options.includes(value)) {
        throw new BadRequestException(`請重新選擇「${product.name}」的${name}`);
      }
      result[name] = value;
    }
    return result;
  }

  available(product: Product, selected: SelectedVariant | null): number {
    return tracksVariants(product) ? (product.variantStock[variantKey(product, selected)] ?? 0) : product.stock;
  }

  /** 合併同商品同規格後檢查庫存（需先 lock） */
  assertAvailable(locked: Map<string, Product>, lines: StockLine[]): StockLine[] {
    const merged = new Map<string, StockLine>();
    for (const line of lines) {
      const product = locked.get(line.productId);
      if (!product || !product.isActive) throw new NotFoundException("部分商品已下架，請更新購物車");
      const selectedVariant = this.normalizeVariant(product, line.selectedVariant);
      const key = `${product.id}|${variantKey(product, selectedVariant)}`;
      const existing = merged.get(key);
      if (existing) existing.quantity += line.quantity;
      else merged.set(key, { productId: product.id, quantity: line.quantity, selectedVariant });
    }
    for (const line of merged.values()) {
      const product = locked.get(line.productId)!;
      const stock = this.available(product, line.selectedVariant);
      if (line.quantity > stock) throw new BadRequestException(`庫存不足：「${product.name}」目前僅剩 ${stock} 件`);
    }
    return [...merged.values()];
  }

  /**
   * 依訂單明細扣庫存。每個明細記錄實際扣減量，重複呼叫不會重複扣。
   * 回傳是否全部足量；不足時扣到 0 並由呼叫端標記人工處理。
   */
  async deductForOrder(tx: Tx, orderId: string): Promise<boolean> {
    return this.move(tx, orderId, "deduct");
  }

  /** 回補先前實際扣減的數量；重複呼叫不會重複回補 */
  async restockForOrder(tx: Tx, orderId: string): Promise<void> {
    await this.move(tx, orderId, "restock");
  }

  private async move(tx: Tx, orderId: string, direction: "deduct" | "restock"): Promise<boolean> {
    const items: OrderItem[] = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId)).for("update");
    const locked = await this.lock(tx, items.map((i) => i.productId));
    let complete = true;
    for (const item of items) {
      const product = locked.get(item.productId);
      const wanted = direction === "deduct" ? item.quantity - item.stockDeducted : item.stockDeducted;
      if (!product || wanted <= 0) continue;

      const key = variantKey(product, item.selectedVariant);
      const byVariant = tracksVariants(product) && key in product.variantStock;
      const current = byVariant ? product.variantStock[key] : tracksVariants(product) ? 0 : product.stock;
      // 商品規格在下單後被修改而對不到時，不猜測要加減哪個規格
      const moved = direction === "deduct" ? Math.min(wanted, Math.max(0, current)) : byVariant || !tracksVariants(product) ? wanted : 0;
      if (moved < wanted) complete = false;
      const delta = direction === "deduct" ? -moved : moved;

      if (byVariant) {
        product.variantStock = { ...product.variantStock, [key]: current + delta };
        product.stock = Object.values(product.variantStock).reduce((a, b) => a + Number(b), 0);
      } else if (moved) {
        product.stock += delta;
      }
      await tx
        .update(products)
        .set({ stock: product.stock, variantStock: product.variantStock, updatedAt: new Date() })
        .where(eq(products.id, product.id));
      await tx
        .update(orderItems)
        .set({ stockDeducted: direction === "deduct" ? item.stockDeducted + moved : 0 })
        .where(eq(orderItems.id, item.id));
    }
    return complete;
  }
}
