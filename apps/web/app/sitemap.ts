import type { MetadataRoute } from "next";
import { getCategories, getProducts } from "@/lib/api";
import { CONTENT_PAGES } from "@/lib/content-pages";
import { SITE_URL } from "@/lib/site";
import type { Product } from "@/lib/types";

// API 故障時回 500 讓搜尋引擎稍後再試，不可產生空的 sitemap
export const dynamic = "force-dynamic";

const PAGE_SIZE = 48;
const MAX_PAGES = 50;

async function allProducts(): Promise<Product[]> {
  const first = await getProducts({ limit: PAGE_SIZE });
  const items = [...first.items];
  for (let page = 2; page <= Math.min(first.pagination.totalPages, MAX_PAGES); page++) {
    items.push(...(await getProducts({ limit: PAGE_SIZE, page })).items);
  }
  return items;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [products, categories] = await Promise.all([allProducts(), getCategories()]);
  return [
    { url: `${SITE_URL}/` },
    { url: `${SITE_URL}/products` },
    ...categories.map((c) => ({ url: `${SITE_URL}/categories/${encodeURIComponent(c.slug)}` })),
    ...products.map((p) => ({ url: `${SITE_URL}/products/${encodeURIComponent(p.slug)}`, lastModified: p.updatedAt })),
    ...CONTENT_PAGES.map((slug) => ({ url: `${SITE_URL}/pages/${slug}` })),
  ];
}
