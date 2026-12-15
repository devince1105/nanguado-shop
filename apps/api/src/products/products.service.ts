import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  getDb,
  products,
  categories,
  cartItems,
  orderItems,
  type NewProduct,
} from "@repo/db";
import { likePattern, paging } from "../common/validation";
import type { CreateProductDto, UpdateProductDto } from "./dto/product.dto";
import { and, asc, count, desc, eq, ilike, type SQL } from "drizzle-orm";

export type ListProductsQuery = {
  category?: string;
  /** 關鍵字搜尋（比對商品名稱，不分大小寫） */
  search?: string;
  sort?: "newest" | "price_asc" | "price_desc";
  page?: number;
  limit?: number;
};


@Injectable()
export class ProductsService {
  async list(query: ListProductsQuery) {
    const db = getDb();
    const { page, limit } = paging(query.page, query.limit, 12, 48);

    const conditions: SQL[] = [eq(products.isActive, true)];

    if (query.category) {
      const category = await db.query.categories.findFirst({
        where: eq(categories.slug, query.category),
      });
      if (!category) {
        throw new NotFoundException(`找不到分類：${query.category}`);
      }
      conditions.push(eq(products.categoryId, category.id));
    }

    const keyword = likePattern(query.search);
    if (keyword) conditions.push(ilike(products.name, keyword));

    const where = and(...conditions);

    const orderBy =
      query.sort === "price_asc"
        ? asc(products.price)
        : query.sort === "price_desc"
          ? desc(products.price)
          : desc(products.createdAt);

    const [items, [{ total }]] = await Promise.all([
      db.query.products.findMany({
        where,
        orderBy,
        limit,
        offset: (page - 1) * limit,
        with: { category: true },
      }),
      db.select({ total: count() }).from(products).where(where),
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async getBySlug(slug: string) {
    const db = getDb();
    const product = await db.query.products.findFirst({
      where: and(eq(products.slug, slug), eq(products.isActive, true)),
      with: { category: true },
    });
    if (!product) {
      throw new NotFoundException(`找不到商品：${slug}`);
    }
    return product;
  }

  async create(dto: CreateProductDto) {
    const db = getDb();
    const values: NewProduct = {
      name: dto.name,
      slug: dto.slug,
      description: dto.description,
      price: dto.price,
      compareAtPrice: dto.compareAtPrice ?? null,
      categoryId: dto.categoryId ?? null,
      images: dto.images ?? [],
      variants: dto.variants ?? [],
      variantStock: dto.variantStock ?? {},
      stock: dto.stock ?? 0,
      isActive: dto.isActive ?? true,
    };
    const [created] = await db.insert(products).values(values).onConflictDoNothing({ target: products.slug }).returning();
    if (!created) throw new BadRequestException(`Slug 已被使用：${dto.slug}`);
    return created;
  }

  // ---------- 後台管理 ----------

  /** 後台列表：不過濾 isActive，支援關鍵字搜尋與分頁 */
  async adminList(query: {
    search?: string;
    categoryId?: string;
    page?: number;
    limit?: number;
  }) {
    const db = getDb();
    const { page, limit } = paging(query.page, query.limit, 20, 100);

    const conditions: SQL[] = [];
    const keyword = likePattern(query.search);
    if (keyword) conditions.push(ilike(products.name, keyword));
    if (query.categoryId) {
      conditions.push(eq(products.categoryId, query.categoryId));
    }
    const where = conditions.length ? and(...conditions) : undefined;

    const [items, [{ total }]] = await Promise.all([
      db.query.products.findMany({
        where,
        orderBy: desc(products.createdAt),
        limit,
        offset: (page - 1) * limit,
        with: { category: true },
      }),
      db.select({ total: count() }).from(products).where(where),
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  /** 部分更新（含上下架 isActive、庫存調整） */
  async update(id: string, { expectedUpdatedAt, ...changes }: UpdateProductDto) {
    return getDb().transaction(async (tx) => {
      // 與下單共用同一把列鎖，避免後台儲存蓋掉剛扣減的庫存
      const [existing] = await tx.select().from(products).where(eq(products.id, id)).for("update");
      if (!existing) throw new NotFoundException(`找不到商品：${id}`);
      if (expectedUpdatedAt && new Date(expectedUpdatedAt).getTime() !== existing.updatedAt.getTime()) {
        throw new ConflictException("此商品在您編輯期間已有異動（例如新訂單扣了庫存），請重新開啟後再修改庫存");
      }
      if (changes.slug && changes.slug !== existing.slug) {
        const dup = await tx.query.products.findFirst({ where: eq(products.slug, changes.slug) });
        if (dup) throw new BadRequestException(`Slug 已被使用：${changes.slug}`);
      }
      // 欄位已由 DTO 白名單過濾；undefined 不會寫入
      const [updated] = await tx.update(products).set({ ...changes, updatedAt: new Date() }).where(eq(products.id, id)).returning();
      return updated;
    });
  }

  /** 刪除商品；已有訂單紀錄時擋下（保留歷史快照），請改用下架 */
  async remove(id: string) {
    const db = getDb();
    const existing = await db.query.products.findFirst({
      where: eq(products.id, id),
    });
    if (!existing) {
      throw new NotFoundException(`找不到商品：${id}`);
    }

    const [{ total: orderRefs }] = await db
      .select({ total: count() })
      .from(orderItems)
      .where(eq(orderItems.productId, id));
    if (orderRefs > 0) {
      throw new BadRequestException(
        "該商品已有訂單紀錄，無法刪除，請改為下架（isActive = false）",
      );
    }

    // 先清掉購物車中的引用，再刪除商品
    await db.delete(cartItems).where(eq(cartItems.productId, id));
    await db.delete(products).where(eq(products.id, id));
    return { success: true };
  }
}
