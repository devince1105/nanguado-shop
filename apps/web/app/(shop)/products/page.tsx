import type { Metadata } from "next";
import { listingCanonical } from "@/lib/site";
import { ProductListing } from "@/components/products/ProductListing";

type Props = {
  searchParams: Promise<{ sort?: string; page?: string }>;
};

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return { title: "全部商品", alternates: { canonical: listingCanonical("/products", (await searchParams).page) } };
}

export default async function ProductsPage({ searchParams }: Props) {
  const params = await searchParams;
  return <ProductListing searchParams={params} basePath="/products" />;
}
