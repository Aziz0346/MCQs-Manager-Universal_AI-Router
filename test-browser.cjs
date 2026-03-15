const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  
  page.on('console', msg => console.log(`[Browser Console] ${msg.type()}: ${msg.text()}`));
  
  await page.goto('http://localhost:8080');
  await page.waitForTimeout(2000);
  
  await page.evaluate(async () => {
    try {
      const module = await import('/src/services/AIService.ts');
      const storageModule = await import('/src/services/StorageService.ts');
      const StorageService = storageModule.StorageService;
      const AIService = module.AIService;
      
      console.log('Seeding dummy providers...');
      
      const groqId = 'dummy-groq-123';
      await StorageService.createProviderInstance({
        id: groqId,
        platform: 'groq',
        model_name: 'llama3-8b-8192',
        priority: 1,
        rotation_mode: 'round_robin',
        active: true,
        consecutive_failures: 0,
        experimental: false
      });
      await StorageService.createProviderKey({
        id: 'key-groq-1',
        provider_instance_id: groqId,
        api_key: 'gsk_dummy_123',
        tokens_used: 0,
        error_count: 0,
        active: true,
      });

      const openrouterId = 'dummy-openrouter-123';
      await StorageService.createProviderInstance({
        id: openrouterId,
        platform: 'openrouter',
        model_name: 'meta-llama/llama-3-8b-instruct:free',
        priority: 2,
        rotation_mode: 'round_robin',
        active: true,
        consecutive_failures: 0,
        experimental: false
      });
      await StorageService.createProviderKey({
        id: 'key-or-1',
        provider_instance_id: openrouterId,
        api_key: 'sk-or-v1-dummy',
        tokens_used: 0,
        error_count: 0,
        active: true,
      });

      console.log('Providers seeded. Testing general request...');
      
      // Test 1: Standard routing
      const res1 = await AIService.executeAITask('expand', 'Hello world', { isPremiumMode: false });
      console.log('Test 1 result: ' + JSON.stringify(res1));
      
    } catch (e) {
      console.error('Test threw error: ' + e.message + '\\n' + e.stack);
    }
  });
  
  await page.waitForTimeout(3000);
  await browser.close();
})();
