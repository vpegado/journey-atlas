# Prints how long each test in an .xcresult bundle took, slowest first, from
#   xcrun xcresulttool get test-results tests --path <bundle>
# on stdin, so the slow ones can be found without opening Xcode.
import json
import re
import sys


def seconds(node):
    if isinstance(node.get("durationInSeconds"), (int, float)):
        return float(node["durationInSeconds"])
    text = str(node.get("duration", ""))
    total = 0.0
    for amount, unit in re.findall(r"([\d.,]+)\s*(h|m|s)", text):
        total += float(amount.replace(",", ".")) * {"h": 3600, "m": 60, "s": 1}[unit]
    return total


def walk(node, out):
    if node.get("nodeType") == "Test Case":
        out.append((seconds(node), node.get("name", "?"), node.get("result", "")))
    for child in node.get("children", []):
        walk(child, out)


cases = []
for root in json.load(sys.stdin).get("testNodes", []):
    walk(root, cases)
for took, name, result in sorted(cases, reverse=True):
    print(f"{took:8.1f} s  {result:8}  {name}")
print(f"{sum(c[0] for c in cases):8.1f} s  in all, {len(cases)} tests")
