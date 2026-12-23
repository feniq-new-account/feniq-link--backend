// The medicines every invented warehouse sells: real product names and pictures
// of the companies that have pictures (data/catalog-images), invented prices.
const fs = require('fs');
const COMPANIES = { 'آسيا': 'Asia Pharma', 'بحري': 'Bahri', 'ابن الهيثم': 'Ibn Al-Haytham', 'راما': 'Rama', 'شفا': 'Shifa', 'السعد': 'Al-Saad', 'يونيفارما': 'Unipharma', 'هيومن فارما': 'Human Pharma', 'دومنا': 'Domna', 'دياموند فارما': 'Diamond Pharma', 'بركات': 'Barakat', 'ابن زهر': 'Ibn Zahr' };
const PER_COMPANY = 70;
const FORMS = [[/SUSP/, 'معلق'], [/DRY SYRUP|SYRUP|SYR\b/, 'شراب'], [/VIAL/, 'فيال'], [/AMP/, 'أمبولات'], [/CAP/, 'محافظ'], [/SUPP/, 'تحاميل'], [/DROP/, 'قطرة'], [/CREAM/, 'كريم'], [/GEL/, 'جل'], [/OINT/, 'مرهم'], [/SPRAY|INHAL/, 'بخاخ'], [/SHAMPOO/, 'شامبو'], [/TAB/, 'أقراص']];
const KINDS = [ // category name, words in the product's name
  ['Antibiotics', /CILLIN|MYCIN|CEF|CEPH|FLOX|KLAV|AMOX|AZI|CLAFOR|MOXI|MICIN|AUGM|FLAZOL|ROZIFAX/], ['Vitamins', /VIT|CAL[CV]|FERR|IRON|ZINC|FOLIC|OMEGA|D3|B12|BARAVIT|MULTI/],
  ['Skin Care', /CREAM|DERM|LOTION|SHAMPOO|OINT|ACNE|SUN|MELASMA|SPF/], ['Chronic Care', /STATIN|SARTAN|PRIL|FORMIN|DIPINE|OLOL|GLI[PNMC]|GLU|COR\b|LIPA|COVA|MONONIT|NORMOT|PLAVIX|GREL|SEMIDE|PIOG/],
  ['Digestive', /PRAZ|OMEP|GAST|SPA[SM]|COLO|LAX|ZANTAC|DOMP|DOMI|BIO|LOPER|ANTACID|MEBEV/], ['Pain Relief', /PROF|FEN|DIC?LO|COX|PARA|MIGR|PAIN|SED|CETAM|ASPIR|TRAM|FLU|COLD|KETO|MELO|PIZO/],
];
module.exports = async ({ M, B, ROOT, warehouses, factors, log }) => {
  const up = require(B + 'src/services/upload.service').uploadImage;
  const Catalog = M('productCatalog'), Product = M('product'), Manufacturer = M('manufacturer');
  const known = new Map(JSON.parse(fs.readFileSync(B + 'src/data/demo-catalog.json')).map((x) => [x.name, x]));
  const cats = new Map((await M('category').find().lean()).map((c) => [c.nameEn, c._id]));
  for (const m of ['product', 'offer', 'productCatalog', 'manufacturerDiscount']) await M(m).deleteMany({});
  const logos = JSON.parse(fs.readFileSync(ROOT + 'data/manufacturer-logos/manifest.json')); const rows = JSON.parse(fs.readFileSync(ROOT + 'data/catalog-images/manifest.json'));
  let n = 0; const items = [];
  for (const [ar, en] of Object.entries(COMPANIES)) {
    const logo = logos.find((l) => l.manufacturerAr === ar);
    await Manufacturer.findOneAndUpdate({ nameAr: ar }, { $set: { nameEn: en, logoUrl: await up(fs.readFileSync(`${ROOT}data/manufacturer-logos/images/${logo.file}`), 'manufacturers') }, $setOnInsert: { key: require(B + 'src/utils/normalizeText').normalizeText(ar) } }, { upsert: true });
    // One size per picture; the medicines whose ingredient is known come first.
    const seen = new Set(); const mine = rows.filter((x) => x.manufacturerAr === ar).sort((a, b) => known.has(b.nameAr) - known.has(a.nameAr)).filter((x) => !seen.has(x.file) && seen.add(x.file));
    const step = Math.max(1, mine.length / PER_COMPANY);
    for (let i = 0; i < Math.min(PER_COMPANY, mine.length); i += 1) {
      const x = mine[Math.floor(i * step)], k = known.get(x.nameAr), form = k?.dosageForm || FORMS.find(([re]) => re.test(x.nameAr))?.[1] || null;
      const kind = KINDS.find(([, re]) => re.test(x.nameAr))?.[0];
      items.push({ doc: await Catalog.create({ nameAr: x.nameAr, nameEn: x.nameAr, manufacturerAr: ar, manufacturerEn: en, categoryId: cats.get(kind) || null, dosageForm: form, strength: k?.strength || x.nameAr.match(/-(\d+(?:\.\d+)?(?:\/\d+)?)\b/)?.[1] || null, activeIngredient: k?.activeIngredient || null, imageMatch: 'exact', imageUrl: await up(fs.readFileSync(`${ROOT}data/catalog-images/images/${x.file}`), 'catalog') }), usd: k?.priceUsd || Math.round((0.6 + ((n * 37) % 90) / 18) * 100) / 100 }); n += 1;
    }
  }
  const now = Date.now(), DAY = 86400000; let sold = 0;
  for (const [w, wh] of warehouses.entries()) for (const [i, { doc, usd }] of items.entries()) {
    if (w && (i * 7 + w * 3) % 5 < 2) continue; // the others carry about 60% each
    const p = await Product.create({ warehouseId: wh._id, masterProductId: doc._id, categoryId: doc.categoryId, unit: 'box', price: Math.round(usd * factors[w] * (1 + (((i * 13 + w * 7) % 9) - 4) / 100) * 100) / 100, isAvailable: (i + w) % 41 !== 0, expiryDate: new Date(now + (300 + (i * 29) % 700) * DAY), productionDate: new Date(now - (60 + (i * 11) % 300) * DAY), bonuses: (i + w) % 6 === 0 ? [{ buy: 10, free: [1, 2, 3][i % 3] }] : (i + w) % 17 === 0 ? [{ buy: 5, free: 1 }] : [] }); sold += 1;
    if ((i + w * 2) % 9 === 2) await M('offer').create({ warehouseId: wh._id, productId: p._id, titleAr: ['عرض الشهر', 'خصم الشتاء', 'كمية محدودة'][i % 3], titleEn: ['Offer of the month', 'Winter discount', 'Limited quantity'][i % 3], discountPercentage: [10, 15, 20, 8][i % 4], startDate: new Date(now - DAY), endDate: new Date(now + 90 * DAY), status: 'approved', approvedAt: new Date(now) });
  }
  log(`${items.length} medicines with pictures, ${sold} on sale in ${warehouses.length} warehouses`);
};
