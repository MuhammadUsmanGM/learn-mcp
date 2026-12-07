export interface PolicyPassageInput {
  line: number;
  content: string;
}

export interface SeedPolicyDocument {
  documentId: string;
  title: string;
  rawText: string;
}

export const MAX_POLICY_CHARS = 12000;
export const MAX_POLICY_PASSAGES = 50;

/**
 * Splits a policy document into one passage per numbered rule or non-empty line,
 * preserving 1-based line numbers so every search result can cite (document, line).
 */
export function splitIntoPassages(rawText: string): PolicyPassageInput[] {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const passages: PolicyPassageInput[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    // Skip markdown top-level headings so only actionable policy rules are indexed
    if (trimmed.startsWith("#")) continue;
    passages.push({
      line: i + 1,
      content: trimmed,
    });
  }

  return passages;
}

/**
 * Sales policy documents for Company A (shared tier — stricter 8% sales-rep discount cap).
 */
export const COMPANY_A_POLICIES: SeedPolicyDocument[] = [
  {
    documentId: "discounts.md",
    title: "Sales Discount Policy",
    rawText: [
      "# Sales Discount Policy",
      "1. Sales representatives may grant up to an 8% discount on standard wholesale orders without manager approval.",
      "2. Discounts above 8% and up to 15% require written approval from the Regional Sales Manager before confirming the quote.",
      "3. New customers receive a one-time 5% onboarding discount on their first confirmed order over PKR 50,000.",
      "4. Volume rebates of 10% apply automatically when a single purchase order exceeds 100 units of the same SKU.",
      "5. Promotional discounts cannot be stacked with volume rebates or seasonal markdowns on the same invoice.",
    ].join("\n"),
  },
  {
    documentId: "returns.md",
    title: "Returns & Refunds Policy",
    rawText: [
      "# Returns & Refunds Policy",
      "1. Unopened items in original sealed packaging may be returned within 14 days of delivery for a full credit note.",
      "2. Opened or unsealed food-grade items cannot be returned unless the batch is spoiled, expired, or damaged on arrival.",
      "3. Damaged or defective deliveries must be reported with photos within 48 hours of receipt for a free replacement.",
      "4. Approved returns of non-defective stock after 7 days carry a 10% warehouse restocking fee.",
    ].join("\n"),
  },
  {
    documentId: "credit-terms.md",
    title: "Credit & Payment Terms",
    rawText: [
      "# Credit & Payment Terms",
      "1. Standard wholesale accounts are billed on Net 30 payment terms from the invoice date.",
      "2. New customers must pay cash on delivery or 100% advance for their first three orders before applying for credit terms.",
      "3. Every credit order above PKR 150,000 requires a signed customer purchase order (PO) attached before dispatch.",
      "4. Invoices overdue by more than 15 days trigger an automatic credit hold on new shipments until the balance is cleared.",
    ].join("\n"),
  },
];

/**
 * Sales policy documents for Company B (enterprise / dedicated tier — higher 15% sales-rep discount cap).
 */
export const COMPANY_B_POLICIES: SeedPolicyDocument[] = [
  {
    documentId: "discounts.md",
    title: "Enterprise Sales Discount Policy",
    rawText: [
      "# Enterprise Sales Discount Policy",
      "1. Account executives may grant up to a 15% discount on standard wholesale orders without manager approval.",
      "2. Discounts above 15% and up to 25% require written sign-off from the Commercial Director before issuing the invoice.",
      "3. New enterprise customers receive a 10% onboarding discount on their first confirmed purchase order over PKR 100,000.",
      "4. Annual contract buyers earn an automatic 12% volume rebate on orders exceeding 200 units per SKU.",
      "5. Clearance items marked final sale are excluded from all additional discounts and rebates.",
    ].join("\n"),
  },
  {
    documentId: "returns.md",
    title: "Enterprise Returns & Claims Policy",
    rawText: [
      "# Enterprise Returns & Claims Policy",
      "1. Unopened wholesale cartons may be returned within 30 days of delivery for a full invoice credit with zero restocking fee.",
      "2. Opened or unsealed items are non-returnable except when a cold-chain breach or factory defect is documented on delivery.",
      "3. Transit damage claims must be logged with warehouse receiving photos within 72 hours for priority replacement.",
      "4. Return pickups for defective batches are scheduled at company expense within two business days.",
    ].join("\n"),
  },
  {
    documentId: "credit-terms.md",
    title: "Enterprise Credit & Billing Policy",
    rawText: [
      "# Enterprise Credit & Billing Policy",
      "1. Approved enterprise retailers receive Net 45 payment terms from the date of invoice.",
      "2. Every enterprise order requires a formal purchase order (PO) number on the invoice before warehouse release.",
      "3. Credit limits above PKR 2,000,000 require annual financial review by the Finance Controller.",
      "4. Accounts past due by more than 30 days incur a 1.5% monthly late fee and pause automated reorders.",
    ].join("\n"),
  },
];

export interface SeedProductDescription {
  sku: string;
  name: string;
  category: string;
  catalogPricePkr: number;
  description: string;
}

export const SAMPLE_PRODUCTS: SeedProductDescription[] = [
  {
    sku: "SKU-RICE-25",
    name: "Basmati Rice 25kg",
    category: "Grains",
    catalogPricePkr: 8500,
    description:
      "Long-grain aged Basmati rice packed in 25kg woven wholesale sacks for restaurants and retail grocers.",
  },
  {
    sku: "SKU-OIL-05",
    name: "Cooking Oil 5L",
    category: "Oils",
    catalogPricePkr: 2700,
    description:
      "Refined vegetable cooking oil in 5-liter food-grade jerry cans suitable for commercial kitchens and retail shelves.",
  },
  {
    sku: "SKU-FLOUR-20",
    name: "Whole Wheat Flour 20kg",
    category: "Grains",
    catalogPricePkr: 2950,
    description:
      "Stone-milled whole wheat chakki flour in 20kg moisture-resistant bags for bakeries and supermarkets.",
  },
  {
    sku: "SKU-TEA-01",
    name: "Black Tea 1kg",
    category: "Beverages",
    catalogPricePkr: 1500,
    description:
      "Strong Kenyan-blend black loose-leaf tea in 1kg foil-sealed packs for tea stalls, cafes, and grocery stores.",
  },
  {
    sku: "SKU-SUGAR-50",
    name: "Refined Sugar 50kg",
    category: "Grains",
    catalogPricePkr: 7600,
    description:
      "Fine white refined cane sugar in 50kg bulk polypropylene sacks for confectioners and wholesale distributors.",
  },
  {
    sku: "SKU-SPICE-01",
    name: "Biryani Masala 1kg",
    category: "Spices",
    catalogPricePkr: 980,
    description:
      "Aromatic whole-ground biryani masala spice blend in 1kg resealable pouches for caterers and food retailers.",
  },
  {
    sku: "SKU-COLD-50",
    name: "Cold-Chain Insulated Crate 50L",
    category: "Cold Chain",
    catalogPricePkr: 18500,
    description:
      "Insulated 50-liter cold-chain transport crate with phase-change gel packs for keeping vaccines and perishables refrigerated between 2C and 8C.",
  },
];
