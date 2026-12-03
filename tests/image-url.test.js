const assert = require('node:assert/strict');
const test = require('node:test');

const { normalizeImageUrl, normalizeImageUrls } = require('../miniprogram/utils/image-url');
const catalogApi = require('../miniprogram/api/catalog');
const orderService = require('../miniprogram/services/order-service');

test('生产环境下过滤历史 /test 和 localhost 图片地址，保留合法线上地址并补全 /uploads 相对路径', () => {
  const options = { apiBaseUrl: 'https://api.shepishi.cn' };

  assert.equal(normalizeImageUrl('/test/categories/quilt-cover.png', options), '');
  assert.equal(normalizeImageUrl('https://www.lk.shepishi.cn/test/categories/quilt-cover.png', options), '');
  assert.equal(normalizeImageUrl('http://localhost:8080/uploads/category/2026/09/29/a.png', options), '');
  assert.equal(normalizeImageUrl('http://127.0.0.1:8080/uploads/category/2026/09/29/a.png', options), '');
  assert.equal(normalizeImageUrl('categories/shirt.png', options), '');

  assert.equal(
    normalizeImageUrl('/uploads/category/2026/12/01/a.png', options),
    'https://api.shepishi.cn/uploads/category/2026/12/01/a.png',
  );
  assert.equal(
    normalizeImageUrl('https://api.shepishi.cn/uploads/category/2026/12/01/b.png', options),
    'https://api.shepishi.cn/uploads/category/2026/12/01/b.png',
  );
});

test('本地开发 API 环境下允许 localhost 上传地址，但仍拒绝 /test 假路径', () => {
  const options = { apiBaseUrl: 'http://127.0.0.1:8080' };

  assert.equal(
    normalizeImageUrl('http://localhost:8080/uploads/category/2026/12/01/a.png', options),
    'http://localhost:8080/uploads/category/2026/12/01/a.png',
  );
  assert.equal(
    normalizeImageUrl('/uploads/category/2026/12/01/b.png', options),
    'http://127.0.0.1:8080/uploads/category/2026/12/01/b.png',
  );
  assert.equal(normalizeImageUrl('/test/categories/shirt.png', options), '');
});

test('normalizeImageUrls 支持逗号拼接字符串并自动去重过滤', () => {
  const options = { apiBaseUrl: 'https://api.shepishi.cn' };
  const result = normalizeImageUrls(
    '/test/categories/shirt.png, http://localhost:8080/uploads/old.png, /uploads/category/a.png, https://api.shepishi.cn/uploads/category/a.png',
    options,
  );
  assert.deepEqual(result, ['https://api.shepishi.cn/uploads/category/a.png']);
});

test('order-service 加载分类时自动剔除无效历史测试图片地址', async () => {
  const originalGetCategories = catalogApi.getCategories;
  catalogApi.getCategories = async () => ([
    {
      id: 2101,
      categoryName: '家纺',
      children: [
        {
          id: 2102,
          categoryName: '被套',
          basePrice: 35,
          imageUrl: ['/test/categories/quilt-cover.png'],
        },
        {
          id: 2103,
          categoryName: '床单',
          basePrice: 28,
          imageUrl: [
            'http://localhost:8080/uploads/category/old.png',
            'https://api.shepishi.cn/uploads/category/2026/12/01/sheet.png',
          ],
        },
      ],
    },
  ]);

  try {
    const groups = await orderService.loadClothingGroups();
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].items[0].imageUrls, []);
    assert.equal(groups[0].items[0].imageUrl, '');
    assert.deepEqual(groups[0].items[1].imageUrls, [
      'https://api.shepishi.cn/uploads/category/2026/12/01/sheet.png',
    ]);
  } finally {
    catalogApi.getCategories = originalGetCategories;
  }
});
