# مستودع النجاح — ملفات الرفع (بروشور 2026-11-24)

- `1-catalog-import.xlsx`: كتالوج الأدمن (154 صنف؛ 5 سيرومات مسعود بأسماء قائمة الوزارة مع المادة والعيار والشكل).
- `2-prices-import.xlsx`: أسعار المستودع — «السعر الصافي» بالبروشور ÷100 (ليرة جديدة)، بلا عروض وبلا كميات.

الترتيب عبر workflow Ops: `warehouse-create` ← `catalog-import` (مرتين، التانية مع الشركات الجديدة) ← `warehouse-import` ← `warehouse-logo` (`data/warehouse-logos/najah.png`)، ولوغوهات الشركات بـ «Link manufacturer logos» مع `pack=data/manufacturer-logos-najah`.
المصدر والسكربت والبديل بالعروض: My-mind `knowledge/feniq/najah/`.
