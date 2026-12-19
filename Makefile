PYTHON ?= $(if $(wildcard .venv/bin/python),.venv/bin/python,python3)

.PHONY: check setup
setup:
	python3 -m venv .venv
	.venv/bin/python -m pip install -q -r requirements-dev.txt

check:
	node skills/setup-agent-skills/scripts/skill-lock.mjs validate
	$(PYTHON) scripts/check-repo.py
	$(PYTHON) scripts/check-budget.py
	node --test --test-reporter=dot scripts/*.test.mjs
