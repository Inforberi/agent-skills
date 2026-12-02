PYTHON ?= python3

.PHONY: check
check:
	node skills/setup-agent-skills/scripts/skill-lock.mjs validate
	$(PYTHON) scripts/check-repo.py
	$(PYTHON) scripts/check-budget.py
	node --test --test-reporter=dot scripts/*.test.mjs
