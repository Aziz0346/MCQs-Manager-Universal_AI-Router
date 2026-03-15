import { ParserService } from "./src/services/ParserService";
import * as fs from "fs";

function testFile(filename) {
    const text = fs.readFileSync(filename, "utf-8");
    const result = ParserService.parseNumberedText(text, "test");
    console.log(`\n--- ${filename} ---`);
    console.log("Total:", result.questions.length);
    console.log("Complete:", result.completeCount);
    const missingOptions = result.questions.filter(q => !q.option_a || !q.option_b);
    console.log("Missing options:", missingOptions.length);
    console.log("Missing answers:", result.questions.filter(q => !q.correct_option).length);

    if (missingOptions.length > 0) {
        console.log("Sample missing options Q:", missingOptions[0].question, "Answer:", missingOptions[0].correct_option);
    }
}

testFile("History of computers.txt");
testFile("hardware of computers.txt");
testFile("Internet and Web Browsers.txt");
