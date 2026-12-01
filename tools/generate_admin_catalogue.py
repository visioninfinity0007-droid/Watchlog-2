from pathlib import Path
import re,json,yaml
root=Path(__file__).resolve().parents[1]
catalogue={}
lines=["# Industry intelligence dictionary","", "Canonical semantic catalogue. Status describes implementation capability, not data availability at any site. Never display raw detection totals as customer KPIs. Use approved site context and the governed report window, local timezone, coverage and configured camera purposes. Null means unknown.", ""]
for industry in ("office","school","restaurant","retail","factory","warehouse","dark_store","security_company","site_association"):
 p=root/"ai-harness"/"site-types"/(industry+".yaml")
 src=p.read_text(encoding="utf-8")
 # Quote comma-containing flow-map strings; preserve every word and status.
 src=re.sub(r"(?m)^(  \w+: \{evidence: )([^\n\"']*?,[^\n]*?)(, status: [a-z_]+\})$",lambda m:m[1]+json.dumps(m[2],ensure_ascii=False)+m[3] if "," in m[2] else m[0],src)
 p.write_text(src,encoding="utf-8")
 policy=yaml.safe_load(src)
 metrics=[]
 lines.extend(["## "+industry.title(),"","Source: ai-harness/site-types/"+industry+".yaml","","| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |","|---|---|---|---|---|"])
 def cell(v):
  return str(v or "Not specified in policy; validate before use").replace("|","\\|").replace("\n"," ")
 for key,status in policy["metric_status"].items():
  assert set(status)<= {"status","evidence"}, (industry,key,status)
  definition=policy.get("metric_definitions",{}).get(key,{})
  if isinstance(definition,str): definition={"definition":definition}
  metrics.append({"key":key,**status})
  caveat=definition.get("caveat") or definition.get("rule")
  limits="; ".join(filter(None,[str(caveat or ""),("Never call: "+", ".join(definition["never_call"])) if definition.get("never_call") else ""]))
  lines.append("| "+" | ".join(map(cell,[key,definition.get("definition") or definition.get("rule"),status.get("status"),status.get("evidence"),limits]))+" |")
 catalogue[industry]=metrics
 lines.append("")
(root/"portal/app/admin/capability-catalogue.generated.json").write_text(json.dumps(catalogue,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
(root/"docs/production/INDUSTRY_INTELLIGENCE_DICTIONARY.md").write_text("\n".join(lines).rstrip()+"\n",encoding="utf-8")
print("Regenerated",sum(map(len,catalogue.values())),"metrics from source policies")
