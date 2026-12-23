---
name: فينيق — الموقع التعريفي
description: حقل برتقالي، شاشات حقيقية على رف الصيدلية، وفاتورة تتقسم على أسابيع.
colors:
  orange: "#F2760A"
  orange-deep: "#C85A00"
  navy: "#16283F"
  silver: "#E4E7EB"
  silver-edge: "#B9BFC7"
  ground: "#0E1A2C"
  paper: "#F7F7F8"
  drawer-front: "#1D3452"
  drawer-front-hover: "#25405F"
  seam: "#0A1422"
  ink-soft: "#46566B"
  on-dark-soft: "#B4C2D6"
typography:
  display:
    fontFamily: "Alexandria, system-ui, sans-serif"
    fontSize: "clamp(2.1rem, 1.3rem + 3.4vw, 3.9rem)"
    fontWeight: 800
    lineHeight: 1.22
    letterSpacing: "-0.01em"
  heading:
    fontFamily: "Alexandria, system-ui, sans-serif"
    fontSize: "clamp(1.7rem, 1.2rem + 2vw, 2.6rem)"
    fontWeight: 800
    lineHeight: 1.3
  body:
    fontFamily: "Alexandria, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.75
  label:
    fontFamily: "Reem Kufi, Alexandria, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.2
rounded:
  plate: "2px"
  drawer: "3px"
  control: "4px"
  cabinet: "6px"
spacing:
  gutter: "clamp(16px, 4vw, 40px)"
  drawer-gap: "8px"
  section: "clamp(64px, 9vw, 120px)"
components:
  button-pull:
    backgroundColor: "{colors.orange}"
    textColor: "#1A1206"
    rounded: "{rounded.control}"
    height: "52px"
  button-plate:
    backgroundColor: "{colors.silver}"
    textColor: "{colors.navy}"
    rounded: "{rounded.control}"
    height: "52px"
  label-plate:
    backgroundColor: "{colors.silver}"
    textColor: "{colors.navy}"
    typography: "{typography.label}"
    rounded: "{rounded.plate}"
  drawer:
    backgroundColor: "{colors.drawer-front}"
    rounded: "{rounded.drawer}"
  drawer-interior:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.navy}"
---

# فينيق — نظام تصميم الموقع التعريفي (`site/`)

النطاق: الموقع العام فقط. لوحة الويب (`web/`) والتطبيق (`phoenix/`) لهما نظامهما،
ويشتركان مع الموقع في ألوان العلامة فقط (`assets/branding/README.md`).

إعادة التصميم 2026-12-23 بطلب المالك (مستوى أعلى + قسم الآجل). الموبايل أولاً: كل قياس يُفحص على 320 و360 و390.

## الفكرة

- **الواجهة:** حقل برتقالي كامل، شاشات التطبيق الحقيقية وعلب أدوية مقصوصة واقفة على رف كحلي.
- **العنصر المميز:** «فاتورة مثال» تتقسم على دفعات أسبوعية مع ختم «بموافقة المستودع». التقسيم بـ `site/credit.js`،
  واختبار الموقع يقارنه بـ `splitAmount` في السيرفر.
- **الإيقاع:** برتقالي ← كحلي (الآجل) ← أبيض (الأدوار) ← كحلي (الأدراج) ← أبيض (الخطوات) ← كحلي (التنزيل) ← أبيض (الأسئلة) ← برتقالي (التواصل).

## الألوان والخطوط

- برتقالي `#F2760A`، كحلي `#16283F`، أرضية `#0E1A2C`، أبيض. النص الثانوي على الغامق `#B4C2D6`. بطاقة الأدوار `#FCE3CB`.
- على البرتقالي: النص كحلي غامق والزر الأساسي كحلي (`.btn--navy`). على الكحلي: الزر الأساسي برتقالي (`.btn--pull`).
- **Alexandria** لكل النصوص والعناوين (800)، و**Reem Kufi** للاسم والختم ولوحات الأدراج فقط. مستضافة ذاتياً.

## القواعد

- **افعل:** وسم أي شاشة أو مبلغ بأنه تجريبي أو مثال.
- **افعل:** الشاشات من التطبيق نفسه (`site/img/app/`)، بلا شاشة فيها عمولة.
- **لا تفعل:** ذكر العمولة، أو شهادات، أو أرقام صيدليات ومستودعات لم تحدث، أو موعد إطلاق غير مؤكد.
- **لا تفعل:** القول إن فينيق يقرض أو يضمن الدين: الآجل اتفاق بين المستودع والصيدلية.
- **لا تفعل:** تدرّجات، زجاج وتغبيش، أو تسميات صغيرة فوق العناوين.
