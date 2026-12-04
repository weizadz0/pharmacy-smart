// Demo data so the app is not empty on first run. Delete data/db.json to reset.
const crypto = require('crypto');
exports.build = () => {
  const mk = (name, governorate, city, address, phone, stock) => ({
    id: crypto.randomBytes(5).toString('hex'), name, governorate, city, address, phone, whatsapp: phone,
    keyHash: crypto.randomBytes(8).toString('hex'), // demo pharmacies can't be edited
    stock, updatedAt: new Date().toISOString()
  });
  return { pharmacies: [
    mk('صيدلية الشفاء (تجريبي)', 'أسيوط', 'أسيوط', 'شارع الجمهورية', '+201000000001', [
      { name: 'بنادول اكسترا', aliases: ['Panadol Extra'], qty: 20, price: 45 },
      { name: 'انسولين لانتوس', aliases: ['Lantus'], qty: 3, price: 520 },
      { name: 'اوجمنتين 1 جم', aliases: ['Augmentin'], qty: 8, price: 135 } ]),
    mk('صيدلية النور (تجريبي)', 'أسيوط', 'ديروط', 'ميدان المحطة', '+201000000002', [
      { name: 'بنادول اكسترا', aliases: ['Panadol Extra'], qty: 5, price: 48 },
      { name: 'كونكور 5 مجم', aliases: ['Concor'], qty: 12, price: 90 } ]),
    mk('صيدلية الأمل (تجريبي)', 'القاهرة', 'مدينة نصر', 'شارع عباس العقاد', '+201000000003', [
      { name: 'انسولين لانتوس', aliases: ['Lantus'], qty: 10, price: 515 },
      { name: 'جلوكوفاج 500', aliases: ['Glucophage'], qty: 30, price: 38 } ])
  ] };
};
