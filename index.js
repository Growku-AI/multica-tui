#!/usr/bin/env node
import React, {useEffect, useMemo, useState} from 'react';
import {render, Box, Text, useInput, useApp} from 'ink';
import {exec} from 'node:child_process';
import {promisify} from 'node:util';

const execAsync = promisify(exec);
const REFRESH_MS = 30000;

const TABS = [
  {key: '1', name: 'Agent Overview'},
  {key: '2', name: 'Issue Board'},
  {key: '3', name: 'Autopilot/Cron'},
  {key: '4', name: 'Stats'}
];

const STATUS_COLORS = {
  idle: 'green',
  running: 'yellow',
  stuck: 'red'
};

const ISSUE_ORDER = ['in_progress', 'todo', 'in_review', 'blocked'];

async function runJson(command) {
  try {
    const {stdout} = await execAsync(command, {maxBuffer: 1024 * 1024 * 10});
    return JSON.parse(stdout.trim() || '[]');
  } catch (error) {
    return {__error: error.message};
  }
}

function formatDate(dateString) {
  if (!dateString) return 'n/a';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return 'n/a';
  return date.toLocaleString();
}

function inferAgentState(agent) {
  const raw = String(agent.status || '').toLowerCase();
  if (raw.includes('stuck') || raw.includes('error') || raw.includes('failed')) return 'stuck';
  if (raw.includes('running') || raw.includes('busy') || raw.includes('active')) return 'running';
  return 'idle';
}

function TabHeader({activeTab}) {
  return React.createElement(
    Box,
    {marginBottom: 1},
    ...TABS.map((tab, index) =>
      React.createElement(
        Text,
        {
          key: tab.key,
          color: activeTab === index ? 'cyan' : 'gray'
        },
        `${tab.key}:${tab.name}${index < TABS.length - 1 ? '  ' : ''}`
      )
    )
  );
}

function StatsBar({workspaceName, agents, issues}) {
  const byStatus = ISSUE_ORDER.map((status) => {
    const count = issues.filter((issue) => issue.status === status).length;
    return `${status}:${count}`;
  }).join(' | ');

  return React.createElement(
    Box,
    {borderStyle: 'round', borderColor: 'cyan', paddingX: 1, marginBottom: 1},
    React.createElement(
      Text,
      null,
      `Workspace: ${workspaceName || 'unknown'} | Agents: ${agents.length} | ${byStatus}`
    )
  );
}

function AgentOverview({agents}) {
  if (!agents.length) {
    return React.createElement(Text, {color: 'yellow'}, 'No agents returned.');
  }

  return React.createElement(
    Box,
    {flexDirection: 'column'},
    React.createElement(Text, {bold: true}, 'Name                           Status      Current Issue'),
    ...agents.map((agent) => {
      const state = inferAgentState(agent);
      const issue = agent.current_issue || agent.issue || '—';
      return React.createElement(
        Text,
        {key: agent.id || agent.name, color: STATUS_COLORS[state] || 'white'},
        `${String(agent.name || 'unknown').padEnd(30)} ${state.padEnd(10)} ${issue}`
      );
    })
  );
}

function IssueBoard({issues}) {
  return React.createElement(
    Box,
    {flexDirection: 'column'},
    ...ISSUE_ORDER.map((status) => {
      const items = issues.filter((issue) => issue.status === status);
      return React.createElement(
        Box,
        {key: status, flexDirection: 'column', marginBottom: 1},
        React.createElement(
          Text,
          {bold: true, color: status === 'blocked' ? 'red' : 'white'},
          `${status} (${items.length})`
        ),
        ...items.slice(0, 5).map((issue) =>
          React.createElement(
            Text,
            {
              key: issue.id,
              color: issue.status === 'blocked' ? 'red' : 'gray'
            },
            `- ${issue.identifier || issue.number || issue.id}: ${issue.title}`
          )
        ),
        items.length === 0 ? React.createElement(Text, {color: 'gray'}, '- none') : null
      );
    })
  );
}

function AutopilotView({autopilots}) {
  if (!autopilots.length) {
    return React.createElement(Text, {color: 'yellow'}, 'No autopilots returned.');
  }

  return React.createElement(
    Box,
    {flexDirection: 'column'},
    React.createElement(Text, {bold: true}, 'Title                          Status      Last Run                 Next Trigger'),
    ...autopilots.map((autopilot) =>
      React.createElement(
        Text,
        {key: autopilot.id, color: autopilot.status === 'active' ? 'green' : 'yellow'},
        `${String(autopilot.title || 'untitled').padEnd(30)} ${String(autopilot.status || 'n/a').padEnd(10)} ${formatDate(autopilot.last_run_at).padEnd(24)} ${formatDate(autopilot.next_trigger_at)}`
      )
    )
  );
}

function StatsView({workspaceName, agents, issues, autopilots, lastRefresh}) {
  const blockedCount = issues.filter((issue) => issue.status === 'blocked').length;
  const inProgress = issues.filter((issue) => issue.status === 'in_progress').length;

  return React.createElement(
    Box,
    {flexDirection: 'column'},
    React.createElement(Text, null, `Workspace: ${workspaceName || 'unknown'}`),
    React.createElement(Text, null, `Agents: ${agents.length}`),
    React.createElement(Text, null, `Autopilots: ${autopilots.length}`),
    React.createElement(Text, null, `In Progress Issues: ${inProgress}`),
    React.createElement(Text, {color: blockedCount > 0 ? 'red' : 'green'}, `Blocked Issues: ${blockedCount}`),
    React.createElement(Text, {color: 'gray'}, `Last refresh: ${lastRefresh ? formatDate(lastRefresh) : 'never'}`)
  );
}

function App() {
  const {exit} = useApp();
  const [activeTab, setActiveTab] = useState(0);
  const [loading, setLoading] = useState(true);
  const [workspace, setWorkspace] = useState({});
  const [agents, setAgents] = useState([]);
  const [issues, setIssues] = useState([]);
  const [autopilots, setAutopilots] = useState([]);
  const [error, setError] = useState('');
  const [lastRefresh, setLastRefresh] = useState('');

  const refresh = async () => {
    setLoading(true);
    const [workspaceData, agentsData, issuesData, autopilotData] = await Promise.all([
      runJson('multica workspace get --output json'),
      runJson('multica agent list --output json'),
      runJson('multica issue list --output json'),
      runJson('multica autopilot list --output json')
    ]);

    const errors = [workspaceData, agentsData, issuesData, autopilotData]
      .filter((item) => item && item.__error)
      .map((item) => item.__error);

    if (errors.length > 0) {
      setError(errors.join(' | '));
    } else {
      setError('');
      setWorkspace(workspaceData || {});
      setAgents(Array.isArray(agentsData) ? agentsData : agentsData.items || []);
      setIssues(Array.isArray(issuesData) ? issuesData : issuesData.items || []);
      setAutopilots(Array.isArray(autopilotData) ? autopilotData : autopilotData.items || []);
      setLastRefresh(new Date().toISOString());
    }

    setLoading(false);
  };

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  useInput((input, key) => {
    if (key.escape || input === 'q') {
      exit();
      return;
    }

    const index = TABS.findIndex((tab) => tab.key === input);
    if (index >= 0) {
      setActiveTab(index);
    }

    if (key.leftArrow) {
      setActiveTab((prev) => (prev - 1 + TABS.length) % TABS.length);
    }

    if (key.rightArrow) {
      setActiveTab((prev) => (prev + 1) % TABS.length);
    }

    if (input === 'r') {
      refresh();
    }
  });

  const content = useMemo(() => {
    if (loading) return React.createElement(Text, {color: 'yellow'}, 'Loading data...');
    if (error) return React.createElement(Text, {color: 'red'}, `Error: ${error}`);

    if (activeTab === 0) return React.createElement(AgentOverview, {agents});
    if (activeTab === 1) return React.createElement(IssueBoard, {issues});
    if (activeTab === 2) return React.createElement(AutopilotView, {autopilots});
    return React.createElement(StatsView, {
      workspaceName: workspace.name,
      agents,
      issues,
      autopilots,
      lastRefresh
    });
  }, [activeTab, agents, autopilots, error, issues, lastRefresh, loading, workspace.name]);

  return React.createElement(
    Box,
    {flexDirection: 'column', paddingX: 1},
    React.createElement(Text, {bold: true, color: 'cyan'}, 'Multica TUI Dashboard  (1-4 switch, ←/→ navigate, r refresh, q quit)'),
    React.createElement(TabHeader, {activeTab}),
    React.createElement(StatsBar, {workspaceName: workspace.name, agents, issues}),
    React.createElement(Box, {flexDirection: 'column'}, content)
  );
}

render(React.createElement(App));
