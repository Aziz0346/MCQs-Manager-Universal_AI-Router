// manual-query.ts
import { AIService } from './src/services/AIService';
import { StorageService } from './src/services/StorageService';

async function testAll() {
  console.log('Testing general long form (Gemini / Openrouter)...');
  const res1 = await AIService.executeAITask('expand', 'What is the capital of France? Reply in one line.', { isPremiumMode: false });
  console.log('General result:', res1);

  console.log('\nTesting MCQ generation...');
  const res2 = await AIService.executeAITask('generate_mcqs', 'The mitochondria is the powerhouse of the cell.', {});
  console.log('MCQ result:', res2);

  console.log('\nTesting Quick Classify (HuggingFace)...');
  const res3 = await AIService.executeAITask('quick_classify', 'Patient shows symptoms of flu.', { candidate_labels: ['medical', 'general'] });
  console.log('Classify result:', res3);
}

// We need to mock localStorage / IndexedDB for this to run in node,
// OR we can just run this inside the browser via console.
console.log('Please copy the following code into your browser DevTools Console:');
console.log(`
  import('/src/services/AIService.ts').then(async ({ AIService }) => {
    console.log('Testing general text...');
    const textResp = await AIService.executeAITask('expand', 'Hello world, summarize this.', { isPremiumMode: false });
    console.log('Text Result:', textResp);
  });
`);
