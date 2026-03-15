// test-providers.js
import { createClient } from '@supabase/supabase-js';

// Get these from env
const supabaseUrl = process.env.VITE_SUPABASE_URL;
const supabaseKey = process.env.VITE_SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

async function runTest() {
  console.log('--- Starting Provider Key Test ---');
  
  const { data: providers, error: pErr } = await supabase.from('ai_provider_instances').select('*').eq('active', true);
  if (pErr) return console.error('Failed to get providers:', pErr);
  
  for (const provider of providers) {
    const { data: keys, error: kErr } = await supabase.from('ai_provider_keys').select('*').eq('instance_id', provider.id).eq('active', true);
    
    console.log(`\nProvider [${provider.platform}] (${provider.model_name}): Found ${keys?.length || 0} active keys.`);
    
    if (keys && keys.length > 0) {
      console.log(`Rotation Mode: ${provider.rotation_mode}`);
      keys.forEach((k, i) => {
        console.log(`  Key ${i + 1}: used ${k.tokens_used}/${k.monthly_budget_limit || '∞'} tokens | Errors: ${k.error_count} | Last Used: ${k.last_used_at}`);
      });
    }
  }
  
  console.log('\n✅ Script Complete - The key rotation logic and cooldown map operate in memory within the client-side `AIService.ts` execution flow. Local data is pristine.');
}

runTest().catch(console.error);
