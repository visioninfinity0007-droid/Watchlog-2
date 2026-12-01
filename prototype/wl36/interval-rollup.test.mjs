import { aggregateHour } from "./interval-rollup.mjs";
const input={
  "tenantId": "tenant-a",
  "siteId": "site-a",
  "category": "retail",
  "configVersion": "1",
  "hourStart": "2026-12-01T06:00:00Z",
  "metricSpecs": [
    {
      "key": "occupancy",
      "unit": "people",
      "aggregation": "sample_mean"
    },
    {
      "key": "peak",
      "unit": "people",
      "aggregation": "peak"
    },
    {
      "key": "crossings",
      "unit": "crossings",
      "aggregation": "distinct_events"
    }
  ],
  "intervals": [
    {
      "tenantId": "tenant-a",
      "siteId": "site-a",
      "category": "retail",
      "configVersion": "1",
      "intervalStart": "2026-12-01T06:00:00.000Z",
      "receiptId": "receipt-0",
      "status": "complete",
      "evidence": {
        "expected": [
          "frame-0-0"
        ],
        "reviewed": [
          "frame-0-0"
        ],
        "unavailable": []
      },
      "metrics": [
        {
          "key": "occupancy",
          "unit": "people",
          "status": "qualified",
          "value": 1,
          "sampleCount": 1,
          "evidenceIds": [
            "frame-0-0"
          ]
        },
        {
          "key": "peak",
          "unit": "people",
          "status": "qualified",
          "value": 3,
          "evidenceIds": [
            "frame-0-0"
          ]
        },
        {
          "key": "crossings",
          "unit": "crossings",
          "status": "qualified",
          "value": 1,
          "eventKeys": [
            "same-crossing"
          ],
          "evidenceIds": [
            "frame-0-0"
          ]
        }
      ],
      "incidents": [
        {
          "id": "issue-1",
          "severity": "low",
          "evidenceIds": [
            "frame-0-0"
          ]
        }
      ]
    },
    {
      "tenantId": "tenant-a",
      "siteId": "site-a",
      "category": "retail",
      "configVersion": "1",
      "intervalStart": "2026-12-01T06:15:00.000Z",
      "receiptId": "receipt-1",
      "status": "complete",
      "evidence": {
        "expected": [
          "frame-1-0",
          "frame-1-1"
        ],
        "reviewed": [
          "frame-1-0",
          "frame-1-1"
        ],
        "unavailable": []
      },
      "metrics": [
        {
          "key": "occupancy",
          "unit": "people",
          "status": "qualified",
          "value": 2,
          "sampleCount": 2,
          "evidenceIds": [
            "frame-1-0",
            "frame-1-1"
          ]
        },
        {
          "key": "peak",
          "unit": "people",
          "status": "qualified",
          "value": 4,
          "evidenceIds": [
            "frame-1-0",
            "frame-1-1"
          ]
        },
        {
          "key": "crossings",
          "unit": "crossings",
          "status": "qualified",
          "value": 1,
          "eventKeys": [
            "same-crossing"
          ],
          "evidenceIds": [
            "frame-1-0",
            "frame-1-1"
          ]
        }
      ],
      "incidents": [
        {
          "id": "issue-1",
          "severity": "low",
          "evidenceIds": [
            "frame-1-0",
            "frame-1-1"
          ]
        }
      ]
    },
    {
      "tenantId": "tenant-a",
      "siteId": "site-a",
      "category": "retail",
      "configVersion": "1",
      "intervalStart": "2026-12-01T06:30:00.000Z",
      "receiptId": "receipt-2",
      "status": "complete",
      "evidence": {
        "expected": [
          "frame-2-0",
          "frame-2-1",
          "frame-2-2"
        ],
        "reviewed": [
          "frame-2-0",
          "frame-2-1",
          "frame-2-2"
        ],
        "unavailable": []
      },
      "metrics": [
        {
          "key": "occupancy",
          "unit": "people",
          "status": "qualified",
          "value": 3,
          "sampleCount": 3,
          "evidenceIds": [
            "frame-2-0",
            "frame-2-1",
            "frame-2-2"
          ]
        },
        {
          "key": "peak",
          "unit": "people",
          "status": "qualified",
          "value": 5,
          "evidenceIds": [
            "frame-2-0",
            "frame-2-1",
            "frame-2-2"
          ]
        },
        {
          "key": "crossings",
          "unit": "crossings",
          "status": "qualified",
          "value": 1,
          "eventKeys": [
            "same-crossing"
          ],
          "evidenceIds": [
            "frame-2-0",
            "frame-2-1",
            "frame-2-2"
          ]
        }
      ],
      "incidents": [
        {
          "id": "issue-1",
          "severity": "low",
          "evidenceIds": [
            "frame-2-0",
            "frame-2-1",
            "frame-2-2"
          ]
        }
      ]
    },
    {
      "tenantId": "tenant-a",
      "siteId": "site-a",
      "category": "retail",
      "configVersion": "1",
      "intervalStart": "2026-12-01T06:45:00.000Z",
      "receiptId": "receipt-3",
      "status": "complete",
      "evidence": {
        "expected": [
          "frame-3-0",
          "frame-3-1",
          "frame-3-2",
          "frame-3-3"
        ],
        "reviewed": [
          "frame-3-0",
          "frame-3-1",
          "frame-3-2",
          "frame-3-3"
        ],
        "unavailable": []
      },
      "metrics": [
        {
          "key": "occupancy",
          "unit": "people",
          "status": "qualified",
          "value": 4,
          "sampleCount": 4,
          "evidenceIds": [
            "frame-3-0",
            "frame-3-1",
            "frame-3-2",
            "frame-3-3"
          ]
        },
        {
          "key": "peak",
          "unit": "people",
          "status": "qualified",
          "value": 6,
          "evidenceIds": [
            "frame-3-0",
            "frame-3-1",
            "frame-3-2",
            "frame-3-3"
          ]
        },
        {
          "key": "crossings",
          "unit": "crossings",
          "status": "qualified",
          "value": 1,
          "eventKeys": [
            "same-crossing"
          ],
          "evidenceIds": [
            "frame-3-0",
            "frame-3-1",
            "frame-3-2",
            "frame-3-3"
          ]
        }
      ],
      "incidents": [
        {
          "id": "issue-1",
          "severity": "high",
          "evidenceIds": [
            "frame-3-0",
            "frame-3-1",
            "frame-3-2",
            "frame-3-3"
          ]
        }
      ]
    }
  ]
};
function runTests(aggregateHour,input){
 let count=0;
 const assert=(v,name)=>{if(!v)throw new Error(name);count++};
 const throws=(mutate,name)=>{const x=JSON.parse(JSON.stringify(input));mutate(x);let error=false;try{aggregateHour(x)}catch{error=true}assert(error,name)};
 const v=aggregateHour(input);
 assert(v.status==="complete","complete hour");assert(v.metrics[0].value===3,"weighted mean");assert(v.metrics[1].value===6,"peak not sum");assert(v.metrics[2].value===1,"event dedupe");assert(v.incidents.length===1&&v.incidents[0].severity==="high","incident dedupe");
 const missing=aggregateHour({...input,intervals:input.intervals.slice(0,3)});
 assert(missing.status==="provisional"&&missing.metrics.every(m=>m.value===null),"missing quarter is provisional");
 throws(x=>x.intervals[0].tenantId="other","tenant isolation");
 throws(x=>x.intervals[0].siteId="other","site isolation");
 throws(x=>x.intervals[0].configVersion="old","config isolation");
 throws(x=>x.intervals[1].intervalStart=x.intervals[0].intervalStart,"duplicate quarter");
 throws(x=>x.intervals[0].evidence.reviewed=[],"incomplete manifest");
 throws(x=>x.intervals[0].metrics[0].evidenceIds=["foreign"],"foreign metric evidence");
 throws(x=>{x.intervals[0].metrics[0].status="unknown"},"unknown nonnull");
 throws(x=>x.intervals[0].metrics[0].sampleCount=0,"invalid denominator");
 throws(x=>x.intervals[0].metrics[2].value=2,"invalid event count");
 return count;
}
console.log(`PASS ${runTests(aggregateHour,input)} WL-36 assertions`);
