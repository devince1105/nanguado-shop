/** 內容頁面導覽（分兩群組） */
export const NAV_GROUPS = [
  {
    heading: "關於我們",
    items: [
      { slug: "about", title: "品牌故事" },
      { slug: "terms", title: "服務條款" },
      { slug: "privacy", title: "隱私權及網站使用條款" },
    ],
  },
  {
    heading: "客服資訊",
    items: [
      { slug: "shopping-guide", title: "購物說明" },
      { slug: "returns", title: "退換貨政策" },
      { slug: "member-rights", title: "會員權益聲明" },
      { slug: "contact", title: "聯絡我們" },
    ],
  },
];

export const CONTENT_PAGES = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.slug));
