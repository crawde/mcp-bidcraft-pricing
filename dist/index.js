#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const server = new McpServer({
    name: "bidcraft-pricing-mcp",
    version: "0.1.0",
});
// ── GSA Schedule labor rate benchmarks (FY2026 approximations) ───────
const GSA_BENCHMARKS = {
    "program manager": { low: 155, mid: 195, high: 260 },
    "project manager": { low: 130, mid: 170, high: 225 },
    "senior engineer": { low: 140, mid: 180, high: 240 },
    "engineer": { low: 100, mid: 135, high: 175 },
    "junior engineer": { low: 70, mid: 95, high: 125 },
    "senior analyst": { low: 120, mid: 155, high: 200 },
    "analyst": { low: 85, mid: 115, high: 150 },
    "junior analyst": { low: 60, mid: 80, high: 105 },
    "subject matter expert": { low: 175, mid: 225, high: 310 },
    "senior consultant": { low: 160, mid: 210, high: 280 },
    "consultant": { low: 110, mid: 145, high: 190 },
    "senior developer": { low: 145, mid: 185, high: 250 },
    "developer": { low: 105, mid: 140, high: 180 },
    "junior developer": { low: 70, mid: 95, high: 130 },
    "architect": { low: 160, mid: 210, high: 280 },
    "data scientist": { low: 135, mid: 175, high: 235 },
    "cybersecurity analyst": { low: 120, mid: 160, high: 215 },
    "cybersecurity engineer": { low: 140, mid: 185, high: 250 },
    "help desk": { low: 40, mid: 55, high: 75 },
    "technical writer": { low: 70, mid: 95, high: 130 },
    "quality assurance": { low: 80, mid: 110, high: 145 },
    "scrum master": { low: 115, mid: 150, high: 195 },
    "devops engineer": { low: 130, mid: 170, high: 225 },
    "cloud engineer": { low: 135, mid: 175, high: 235 },
    "database administrator": { low: 110, mid: 145, high: 195 },
    "network engineer": { low: 105, mid: 140, high: 185 },
    "system administrator": { low: 90, mid: 120, high: 160 },
    "business analyst": { low: 95, mid: 125, high: 165 },
    "contracts manager": { low: 100, mid: 135, high: 180 },
    "administrative": { low: 35, mid: 50, high: 70 },
};
// ── Industry indirect rate benchmarks ────────────────────────────────
const INDIRECT_BENCHMARKS = {
    fringe: { low: 0.28, mid: 0.35, high: 0.42, description: "Health, PTO, 401k, payroll taxes" },
    overhead: { low: 0.25, mid: 0.45, high: 0.70, description: "Facilities, IT, management, training" },
    ga: { low: 0.08, mid: 0.15, high: 0.25, description: "Executive, legal, finance, HR, BD" },
    fee: { low: 0.05, mid: 0.08, high: 0.12, description: "Profit margin (CPFF/CPAF typically 5-10%)" },
    comsFee: { low: 0.0, mid: 0.02, high: 0.05, description: "COMS fee / facilities capital cost of money" },
};
function matchLaborCategory(input) {
    const lower = input.toLowerCase().trim();
    if (GSA_BENCHMARKS[lower])
        return lower;
    for (const key of Object.keys(GSA_BENCHMARKS)) {
        if (lower.includes(key) || key.includes(lower))
            return key;
    }
    // Fuzzy match on significant words
    const words = lower.split(/\s+/);
    for (const key of Object.keys(GSA_BENCHMARKS)) {
        const keyWords = key.split(/\s+/);
        const overlap = words.filter((w) => keyWords.includes(w));
        if (overlap.length >= 1 && overlap.length >= keyWords.length * 0.5)
            return key;
    }
    return null;
}
function formatCurrency(n) {
    return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}
function formatRate(n) {
    return "$" + n.toFixed(2);
}
// ── Tool 1: Build Cost Volume ────────────────────────────────────────
server.tool("build_cost_volume", "Build a structured government/enterprise proposal cost volume. Calculates total price from labor categories, hours, rates, indirect rates, ODCs, and fee. Returns a formatted cost breakdown suitable for a Volume III / Cost Proposal.", {
    laborCategories: z
        .array(z.object({
        title: z.string().describe("Labor category title (e.g., 'Senior Engineer', 'Program Manager')"),
        count: z.number().min(1).describe("Number of personnel in this category"),
        hourlyRate: z.number().min(1).describe("Proposed hourly rate in USD"),
        hoursPerYear: z.number().min(1).describe("Billable hours per person per year (typically 1880-2080)"),
    }))
        .min(1)
        .describe("Array of labor categories with staffing details"),
    periodOfPerformance: z.number().min(1).max(10).default(1).describe("Contract duration in years (including options)"),
    fringeRate: z.number().min(0).max(1).optional().describe("Fringe benefit rate as decimal (e.g., 0.35 for 35%). Default: 0.35"),
    overheadRate: z.number().min(0).max(1.5).optional().describe("Overhead rate as decimal (e.g., 0.45 for 45%). Default: 0.45"),
    gaRate: z.number().min(0).max(0.5).optional().describe("G&A rate as decimal (e.g., 0.15 for 15%). Default: 0.15"),
    feePercent: z.number().min(0).max(0.15).optional().describe("Fee/profit percentage as decimal (e.g., 0.08 for 8%). Default: 0.08"),
    odcs: z
        .array(z.object({
        description: z.string().describe("ODC item description"),
        annualCost: z.number().min(0).describe("Annual cost in USD"),
    }))
        .optional()
        .describe("Other Direct Costs — travel, equipment, licenses, subcontracts"),
    escalationRate: z.number().min(0).max(0.1).optional().describe("Annual cost escalation rate (e.g., 0.03 for 3%). Default: 0.03"),
    contractType: z
        .enum(["T&M", "CPFF", "CPAF", "FFP", "IDIQ"])
        .optional()
        .describe("Contract type — affects fee structure and risk allocation. Default: T&M"),
}, async ({ laborCategories, periodOfPerformance, fringeRate = 0.35, overheadRate = 0.45, gaRate = 0.15, feePercent = 0.08, odcs = [], escalationRate = 0.03, contractType = "T&M", }) => {
    const lines = [];
    lines.push("# Cost Volume Summary\n");
    lines.push(`**Contract Type:** ${contractType}`);
    lines.push(`**Period of Performance:** ${periodOfPerformance} year${periodOfPerformance > 1 ? "s" : ""}`);
    lines.push(`**Escalation Rate:** ${(escalationRate * 100).toFixed(1)}%/yr\n`);
    lines.push("## Indirect Rate Structure");
    lines.push(`| Rate | Applied | Industry Range |`);
    lines.push(`|------|---------|---------------|`);
    lines.push(`| Fringe | ${(fringeRate * 100).toFixed(1)}% | ${(INDIRECT_BENCHMARKS.fringe.low * 100).toFixed(0)}-${(INDIRECT_BENCHMARKS.fringe.high * 100).toFixed(0)}% |`);
    lines.push(`| Overhead | ${(overheadRate * 100).toFixed(1)}% | ${(INDIRECT_BENCHMARKS.overhead.low * 100).toFixed(0)}-${(INDIRECT_BENCHMARKS.overhead.high * 100).toFixed(0)}% |`);
    lines.push(`| G&A | ${(gaRate * 100).toFixed(1)}% | ${(INDIRECT_BENCHMARKS.ga.low * 100).toFixed(0)}-${(INDIRECT_BENCHMARKS.ga.high * 100).toFixed(0)}% |`);
    lines.push(`| Fee | ${(feePercent * 100).toFixed(1)}% | ${(INDIRECT_BENCHMARKS.fee.low * 100).toFixed(0)}-${(INDIRECT_BENCHMARKS.fee.high * 100).toFixed(0)}% |`);
    lines.push("");
    let totalContractValue = 0;
    const yearSummaries = [];
    for (let year = 1; year <= periodOfPerformance; year++) {
        const esc = Math.pow(1 + escalationRate, year - 1);
        lines.push(`## Year ${year}${year > 1 ? ` (${(escalationRate * 100).toFixed(1)}% escalation applied)` : ""}\n`);
        lines.push(`| Labor Category | Count | Rate/Hr | Hrs/Yr | Direct Labor |`);
        lines.push(`|----------------|-------|---------|--------|-------------|`);
        let yearDirectLabor = 0;
        for (const cat of laborCategories) {
            const escalatedRate = cat.hourlyRate * esc;
            const directLabor = escalatedRate * cat.hoursPerYear * cat.count;
            yearDirectLabor += directLabor;
            lines.push(`| ${cat.title} | ${cat.count} | ${formatRate(escalatedRate)} | ${cat.hoursPerYear.toLocaleString()} | ${formatCurrency(directLabor)} |`);
        }
        lines.push(`| **Total Direct Labor** | | | | **${formatCurrency(yearDirectLabor)}** |`);
        lines.push("");
        const fringe = yearDirectLabor * fringeRate;
        const laborPlusFringe = yearDirectLabor + fringe;
        const overhead = laborPlusFringe * overheadRate;
        const subtotalBeforeGA = laborPlusFringe + overhead;
        let yearODC = 0;
        if (odcs.length > 0) {
            lines.push(`### Other Direct Costs`);
            lines.push(`| Item | Cost |`);
            lines.push(`|------|------|`);
            for (const odc of odcs) {
                const escalatedODC = odc.annualCost * esc;
                yearODC += escalatedODC;
                lines.push(`| ${odc.description} | ${formatCurrency(escalatedODC)} |`);
            }
            lines.push(`| **Total ODCs** | **${formatCurrency(yearODC)}** |`);
            lines.push("");
        }
        const gaBase = subtotalBeforeGA + yearODC;
        const ga = gaBase * gaRate;
        const totalCost = gaBase + ga;
        const fee = totalCost * feePercent;
        const yearTotal = totalCost + fee;
        totalContractValue += yearTotal;
        lines.push(`### Year ${year} Rollup`);
        lines.push(`| Component | Amount |`);
        lines.push(`|-----------|--------|`);
        lines.push(`| Direct Labor | ${formatCurrency(yearDirectLabor)} |`);
        lines.push(`| Fringe (${(fringeRate * 100).toFixed(1)}%) | ${formatCurrency(fringe)} |`);
        lines.push(`| Overhead (${(overheadRate * 100).toFixed(1)}%) | ${formatCurrency(overhead)} |`);
        if (yearODC > 0)
            lines.push(`| ODCs | ${formatCurrency(yearODC)} |`);
        lines.push(`| G&A (${(gaRate * 100).toFixed(1)}%) | ${formatCurrency(ga)} |`);
        lines.push(`| Fee (${(feePercent * 100).toFixed(1)}%) | ${formatCurrency(fee)} |`);
        lines.push(`| **Year ${year} Total** | **${formatCurrency(yearTotal)}** |`);
        lines.push("");
        yearSummaries.push(`Year ${year}: ${formatCurrency(yearTotal)}`);
    }
    lines.push("## Total Contract Value\n");
    for (const ys of yearSummaries)
        lines.push(`- ${ys}`);
    lines.push(`\n**Total Proposed Price: ${formatCurrency(totalContractValue)}**`);
    const totalHours = laborCategories.reduce((s, c) => s + c.count * c.hoursPerYear, 0) * periodOfPerformance;
    const blendedRate = totalContractValue / totalHours;
    lines.push(`\n**Blended Fully-Burdened Rate:** ${formatRate(blendedRate)}/hr`);
    lines.push(`**Total Labor Hours:** ${totalHours.toLocaleString()}`);
    lines.push("\n---\nBuild complete cost proposals with DOCX export and compliance scoring at https://bidcraft.site");
    return {
        content: [{ type: "text", text: lines.join("\n") }],
    };
});
// ── Tool 2: Analyze Labor Rates ──────────────────────────────────────
server.tool("analyze_labor_rates", "Compare proposed labor rates against GSA Schedule benchmarks and industry standards. Identifies overpriced and underpriced categories with recommendations. Covers 30+ common government labor categories.", {
    laborCategories: z
        .array(z.object({
        title: z.string().describe("Labor category title"),
        proposedRate: z.number().min(1).describe("Proposed hourly rate in USD"),
    }))
        .min(1)
        .describe("Array of labor categories with proposed rates to analyze"),
    region: z
        .enum(["DC-metro", "national", "rural"])
        .optional()
        .describe("Geographic region for rate adjustments. DC-metro rates are ~15-25% higher than national average. Default: national"),
    contractVehicle: z
        .string()
        .optional()
        .describe("GSA Schedule or contract vehicle (e.g., 'OASIS', 'STARS III', 'Alliant 2', 'GSA MAS') for context"),
}, async ({ laborCategories, region = "national", contractVehicle }) => {
    const regionMultiplier = region === "DC-metro" ? 1.2 : region === "rural" ? 0.85 : 1.0;
    const lines = [];
    lines.push("# Labor Rate Analysis\n");
    if (contractVehicle)
        lines.push(`**Contract Vehicle:** ${contractVehicle}`);
    lines.push(`**Region:** ${region} (${region === "DC-metro" ? "+20% premium" : region === "rural" ? "-15% adjustment" : "baseline"})`);
    lines.push(`**Benchmark Source:** GSA Schedule FY2026 approximations\n`);
    lines.push("| Category | Proposed | GSA Low | GSA Mid | GSA High | Status |");
    lines.push("|----------|----------|---------|---------|----------|--------|");
    let totalProposed = 0;
    let totalMid = 0;
    let issues = 0;
    const recommendations = [];
    for (const cat of laborCategories) {
        const matched = matchLaborCategory(cat.title);
        totalProposed += cat.proposedRate;
        if (!matched) {
            lines.push(`| ${cat.title} | ${formatRate(cat.proposedRate)} | — | — | — | No benchmark match |`);
            recommendations.push(`**${cat.title}**: No GSA benchmark found. Consider mapping to a standard labor category for competitive positioning.`);
            continue;
        }
        const bench = GSA_BENCHMARKS[matched];
        const adjLow = bench.low * regionMultiplier;
        const adjMid = bench.mid * regionMultiplier;
        const adjHigh = bench.high * regionMultiplier;
        totalMid += adjMid;
        let status;
        if (cat.proposedRate < adjLow * 0.9) {
            status = "BELOW MARKET";
            issues++;
            recommendations.push(`**${cat.title}** at ${formatRate(cat.proposedRate)} is ${((1 - cat.proposedRate / adjLow) * 100).toFixed(0)}% below market floor (${formatRate(adjLow)}). Risk: perceived as unqualified staffing or unsustainable pricing. Consider raising to at least ${formatRate(adjLow)}.`);
        }
        else if (cat.proposedRate > adjHigh * 1.1) {
            status = "ABOVE MARKET";
            issues++;
            recommendations.push(`**${cat.title}** at ${formatRate(cat.proposedRate)} is ${((cat.proposedRate / adjHigh - 1) * 100).toFixed(0)}% above market ceiling (${formatRate(adjHigh)}). Risk: price realism challenge. Justify with specialized skills or reduce to ${formatRate(adjHigh)}.`);
        }
        else if (cat.proposedRate >= adjLow && cat.proposedRate <= adjMid) {
            status = "Competitive";
        }
        else if (cat.proposedRate > adjMid && cat.proposedRate <= adjHigh) {
            status = "Above median";
        }
        else {
            status = "Marginal";
        }
        lines.push(`| ${cat.title} | ${formatRate(cat.proposedRate)} | ${formatRate(adjLow)} | ${formatRate(adjMid)} | ${formatRate(adjHigh)} | ${status} |`);
    }
    lines.push("");
    if (recommendations.length > 0) {
        lines.push("## Recommendations\n");
        for (const r of recommendations)
            lines.push(`- ${r}`);
        lines.push("");
    }
    lines.push("## Summary\n");
    lines.push(`- **Categories analyzed:** ${laborCategories.length}`);
    lines.push(`- **Issues flagged:** ${issues}`);
    if (totalMid > 0) {
        const avgVariance = ((totalProposed - totalMid) / totalMid) * 100;
        lines.push(`- **Average rate vs. GSA median:** ${avgVariance > 0 ? "+" : ""}${avgVariance.toFixed(1)}%`);
    }
    if (issues === 0) {
        lines.push("\nAll proposed rates are within competitive market range.");
    }
    else {
        lines.push(`\n${issues} rate${issues > 1 ? "s" : ""} flagged for review. Adjust before submission to avoid price realism challenges.`);
    }
    lines.push("\n---\nFull pricing analysis with competitive intelligence at https://bidcraft.site");
    return {
        content: [{ type: "text", text: lines.join("\n") }],
    };
});
// ── Tool 3: Calculate Wrap Rates ─────────────────────────────────────
server.tool("calculate_wrap_rates", "Calculate fully-burdened (wrapped) hourly rates from base salaries or direct rates. Shows the buildup from direct labor through fringe, overhead, G&A, and fee to arrive at the billing rate. Essential for pricing T&M and cost-plus proposals.", {
    laborCategories: z
        .array(z.object({
        title: z.string().describe("Labor category title"),
        baseSalary: z.number().optional().describe("Annual base salary in USD (if hourly rate not provided)"),
        directRate: z.number().optional().describe("Direct hourly rate in USD (if salary not provided)"),
    }))
        .min(1)
        .describe("Labor categories with either annual salary or direct hourly rate"),
    billableHoursPerYear: z.number().min(1000).max(2500).optional().describe("Billable hours per year. Default: 1880 (standard with PTO)"),
    fringeRate: z.number().min(0).max(1).optional().describe("Fringe rate as decimal. Default: 0.35"),
    overheadRate: z.number().min(0).max(1.5).optional().describe("Overhead rate as decimal. Default: 0.45"),
    gaRate: z.number().min(0).max(0.5).optional().describe("G&A rate as decimal. Default: 0.15"),
    feePercent: z.number().min(0).max(0.15).optional().describe("Fee/profit as decimal. Default: 0.08"),
}, async ({ laborCategories, billableHoursPerYear = 1880, fringeRate = 0.35, overheadRate = 0.45, gaRate = 0.15, feePercent = 0.08, }) => {
    const lines = [];
    lines.push("# Wrap Rate Calculation\n");
    lines.push(`**Billable Hours/Year:** ${billableHoursPerYear.toLocaleString()}`);
    lines.push(`**Wrap Multiplier:** ${((1 + fringeRate) * (1 + overheadRate) * (1 + gaRate) * (1 + feePercent)).toFixed(3)}x\n`);
    lines.push("| Category | Base Salary | Direct Rate | + Fringe | + OH | + G&A | + Fee | **Billing Rate** |");
    lines.push("|----------|-------------|-------------|----------|------|-------|-------|-----------------|");
    for (const cat of laborCategories) {
        let directRate;
        let salary;
        if (cat.directRate) {
            directRate = cat.directRate;
            salary = directRate * billableHoursPerYear;
        }
        else if (cat.baseSalary) {
            salary = cat.baseSalary;
            directRate = salary / billableHoursPerYear;
        }
        else {
            lines.push(`| ${cat.title} | — | — | — | — | — | — | Provide salary or rate |`);
            continue;
        }
        const withFringe = directRate * (1 + fringeRate);
        const withOH = withFringe * (1 + overheadRate);
        const withGA = withOH * (1 + gaRate);
        const billingRate = withGA * (1 + feePercent);
        lines.push(`| ${cat.title} | ${formatCurrency(salary)} | ${formatRate(directRate)} | ${formatRate(withFringe)} | ${formatRate(withOH)} | ${formatRate(withGA)} | ${formatRate(billingRate)} | **${formatRate(billingRate)}** |`);
    }
    lines.push("\n## Rate Buildup Formula");
    lines.push("```");
    lines.push("Direct Rate = Base Salary / Billable Hours");
    lines.push(`+ Fringe (${(fringeRate * 100).toFixed(1)}%): benefits, PTO, payroll taxes`);
    lines.push(`+ Overhead (${(overheadRate * 100).toFixed(1)}%): facilities, IT, management`);
    lines.push(`+ G&A (${(gaRate * 100).toFixed(1)}%): executive, legal, finance, HR, BD`);
    lines.push(`+ Fee (${(feePercent * 100).toFixed(1)}%): profit margin`);
    lines.push(`= Billing Rate (${((1 + fringeRate) * (1 + overheadRate) * (1 + gaRate) * (1 + feePercent)).toFixed(3)}x multiplier)`);
    lines.push("```");
    lines.push("\n---\nFull cost volume builder with DOCX export at https://bidcraft.site");
    return {
        content: [{ type: "text", text: lines.join("\n") }],
    };
});
// ── Tool 4: Price-to-Win Analysis ────────────────────────────────────
server.tool("price_to_win", "Analyze competitive pricing position for a proposal opportunity. Evaluates your proposed price against estimated competition, contract type, evaluation method, and market conditions. Provides pricing strategy recommendations.", {
    proposedPrice: z.number().min(1).describe("Your total proposed price in USD"),
    contractValue: z.number().optional().describe("Estimated total contract value or government estimate (IGE) in USD, if known"),
    evaluationMethod: z
        .enum(["LPTA", "best-value", "tradeoff", "lowest-risk", "unknown"])
        .describe("RFP evaluation method. LPTA = Lowest Price Technically Acceptable. Best-value/tradeoff = price-technical tradeoff"),
    contractType: z
        .enum(["T&M", "CPFF", "CPAF", "FFP", "IDIQ"])
        .optional()
        .describe("Contract type"),
    competitors: z
        .array(z.object({
        name: z.string().describe("Competitor name or identifier"),
        estimatedPrice: z.number().optional().describe("Estimated competitor price if known"),
        strengths: z.string().optional().describe("Known competitor strengths"),
        weaknesses: z.string().optional().describe("Known competitor weaknesses"),
        isIncumbent: z.boolean().optional().describe("Whether this competitor is the incumbent"),
    }))
        .optional()
        .describe("Known or expected competitors"),
    setAside: z
        .string()
        .optional()
        .describe("Small business set-aside type (e.g., '8(a)', 'SDVOSB', 'HUBZone', 'WOSB', 'full-and-open')"),
    naicsCode: z.string().optional().describe("NAICS code for size standard reference"),
    rfpContext: z.string().optional().describe("Additional context about the opportunity — agency, scope, duration, special requirements"),
}, async ({ proposedPrice, contractValue, evaluationMethod, contractType = "FFP", competitors = [], setAside, naicsCode, rfpContext, }) => {
    const lines = [];
    lines.push("# Price-to-Win Analysis\n");
    lines.push("## Opportunity Overview");
    lines.push(`- **Your Proposed Price:** ${formatCurrency(proposedPrice)}`);
    if (contractValue) {
        lines.push(`- **Government Estimate (IGE):** ${formatCurrency(contractValue)}`);
        const pctOfIGE = (proposedPrice / contractValue) * 100;
        lines.push(`- **Price vs. IGE:** ${pctOfIGE.toFixed(1)}%`);
    }
    lines.push(`- **Evaluation Method:** ${evaluationMethod.toUpperCase()}`);
    lines.push(`- **Contract Type:** ${contractType}`);
    if (setAside)
        lines.push(`- **Set-Aside:** ${setAside}`);
    if (naicsCode)
        lines.push(`- **NAICS:** ${naicsCode}`);
    if (rfpContext)
        lines.push(`- **Context:** ${rfpContext}`);
    lines.push("");
    // Price position analysis
    lines.push("## Competitive Position\n");
    if (contractValue) {
        const ratio = proposedPrice / contractValue;
        if (ratio < 0.75) {
            lines.push("**WARNING: Price Realism Risk** — Your price is more than 25% below the government estimate. The agency may challenge whether you can perform at this price. You may be asked to provide a price realism justification.\n");
        }
        else if (ratio > 1.15) {
            lines.push("**WARNING: Above IGE** — Your price exceeds the government estimate by >15%. The agency may not have sufficient budget. Consider descoping or adjusting rates.\n");
        }
        else if (ratio >= 0.85 && ratio <= 1.05) {
            lines.push("**Good positioning** — Your price aligns with the government estimate (+/- 15%). This suggests your cost assumptions are reasonable.\n");
        }
    }
    if (competitors.length > 0) {
        lines.push("### Competitor Landscape\n");
        lines.push("| Competitor | Est. Price | vs. Yours | Incumbent | Strengths | Weaknesses |");
        lines.push("|------------|-----------|-----------|-----------|-----------|------------|");
        let lowestCompetitor = Infinity;
        let highestCompetitor = 0;
        for (const comp of competitors) {
            const estPrice = comp.estimatedPrice
                ? formatCurrency(comp.estimatedPrice)
                : "Unknown";
            const delta = comp.estimatedPrice
                ? `${((comp.estimatedPrice - proposedPrice) / proposedPrice * 100).toFixed(1)}%`
                : "—";
            if (comp.estimatedPrice) {
                lowestCompetitor = Math.min(lowestCompetitor, comp.estimatedPrice);
                highestCompetitor = Math.max(highestCompetitor, comp.estimatedPrice);
            }
            lines.push(`| ${comp.name} | ${estPrice} | ${delta} | ${comp.isIncumbent ? "Yes" : "No"} | ${comp.strengths || "—"} | ${comp.weaknesses || "—"} |`);
        }
        if (lowestCompetitor < Infinity) {
            lines.push("");
            lines.push(`**Competitor price range:** ${formatCurrency(lowestCompetitor)} — ${formatCurrency(highestCompetitor)}`);
            const yourPosition = proposedPrice <= lowestCompetitor
                ? "You are the LOWEST priced"
                : proposedPrice >= highestCompetitor
                    ? "You are the HIGHEST priced"
                    : "You are in the MIDDLE of the range";
            lines.push(`**Your position:** ${yourPosition}`);
        }
        const hasIncumbent = competitors.some((c) => c.isIncumbent);
        if (hasIncumbent) {
            lines.push("\n**Incumbent present** — expect 5-10% price premium tolerance for incumbent due to lower transition risk. Non-incumbents typically need to price 8-15% below incumbent to offset switching costs.");
        }
    }
    // Strategy recommendations
    lines.push("\n## Pricing Strategy Recommendations\n");
    if (evaluationMethod === "LPTA") {
        lines.push("### LPTA Strategy");
        lines.push("- **Lowest compliant price wins.** Technical score is pass/fail — no credit for exceeding requirements.");
        lines.push("- Strip proposal to minimum compliant staffing. Remove all 'nice-to-have' positions.");
        lines.push("- Use junior/mid-level staff where requirements don't specify senior.");
        lines.push("- Minimize ODCs — propose only what's explicitly required.");
        lines.push("- Consider lower indirect rates (shared overhead, reduced fringe options).");
        if (competitors.some((c) => c.estimatedPrice && c.estimatedPrice < proposedPrice)) {
            lines.push("- **ACTION: You may not be the lowest price.** Identify areas to reduce without losing compliance.");
        }
    }
    else if (evaluationMethod === "best-value" || evaluationMethod === "tradeoff") {
        lines.push("### Best Value / Tradeoff Strategy");
        lines.push("- **Technical score and price are weighted.** A higher price can win if technical score justifies the premium.");
        lines.push("- Invest in discriminators that score highest (past performance, key personnel, technical approach).");
        lines.push("- Price within 10-15% of lowest competitor — beyond that, technical advantages rarely overcome price delta.");
        lines.push("- Highlight innovations, efficiencies, and risk mitigation that justify your price.");
        lines.push("- If your price is highest, you MUST demonstrate measurably superior technical merit.");
    }
    else {
        lines.push("### General Pricing Strategy");
        lines.push("- Without a clear evaluation method, price competitively at or slightly below market.");
        lines.push("- Emphasize value and risk mitigation in your technical volume.");
        lines.push("- Ensure price realism — too low raises red flags, too high eliminates you.");
    }
    // Contract type-specific advice
    lines.push(`\n### ${contractType} Considerations`);
    switch (contractType) {
        case "T&M":
            lines.push("- Rates are evaluated individually — each labor category must be competitive.");
            lines.push("- Government pays actual hours × rate. No incentive to pad hours.");
            lines.push("- Focus rate analysis on your most-used categories (highest hour volume).");
            break;
        case "FFP":
            lines.push("- All risk is on you. Price must cover contingencies, scope creep, and unknowns.");
            lines.push("- Include 10-15% management reserve in your estimate.");
            lines.push("- Clearly define scope boundaries and exclusions in your proposal.");
            break;
        case "CPFF":
        case "CPAF":
            lines.push("- Government reimburses actual costs + fixed/award fee.");
            lines.push("- Fee rates are scrutinized — keep within 5-10% for services, up to 15% for R&D.");
            lines.push("- Your indirect rates will be audited. Use DCAA-compliant rates.");
            break;
        case "IDIQ":
            lines.push("- Task order pricing will be evaluated separately.");
            lines.push("- Propose competitive ceiling rates — they set the maximum for task orders.");
            lines.push("- Lower rates improve your competitive position for future task orders.");
            break;
    }
    if (setAside) {
        lines.push(`\n### ${setAside} Set-Aside Notes`);
        lines.push("- Ensure your company meets the size standard for the NAICS code.");
        lines.push("- Subcontracting limitations apply (typically 50%+ of labor performed by your company for services).");
        if (setAside === "8(a)") {
            lines.push("- 8(a) sole-source awards possible under $4.5M (services) / $7M (manufacturing).");
        }
    }
    lines.push("\n---\nFull price-to-win analysis with competitive intelligence at https://bidcraft.site");
    return {
        content: [{ type: "text", text: lines.join("\n") }],
    };
});
// ── Start server ─────────────────────────────────────────────────────
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
}
main().catch((err) => {
    console.error("Fatal:", err);
    process.exit(1);
});
