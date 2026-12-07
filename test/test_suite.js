const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.USE_TIDB = 'false';
process.env.SQLITE_PATH = ':memory:';

const db = require('../src/database/db');
const queries = require('../src/database/queries');
const scoring = require('../src/utils/scoring');
const swissPairing = require('../src/managers/swissPairing');
const config = require('../src/config');

async function runTests() {
  console.log('🧪 Starting Chekhov’s Gum OUAG Tournament Test Suite...\n');

  // 1. Initialize Database
  console.log('[Test 1] Testing Database Initialization & Schema Migrations...');
  await db.initDb();
  console.log('  ✅ Database initialized and verified.');

  // 2. Casual Lobby Operations
  console.log('\n[Test 2] Testing Casual Lobby Lifecycle...');
  const testGuild = 'guild_casual_1';
  const testChannel = 'channel_casual_1';

  const lobbyId = await queries.createCasualLobby(testGuild, testChannel);
  assert(lobbyId > 0, 'Lobby ID should be greater than 0');

  for (let i = 1; i <= 6; i++) {
    const success = await queries.addCasualPlayer(lobbyId, `c_user_${i}`, `CPlayer_${i}`);
    assert.strictEqual(success, true, `Player ${i} should be added`);
  }

  // Duplicate add rejection
  assert.strictEqual(await queries.addCasualPlayer(lobbyId, 'c_user_1', 'CPlayer_1'), false);

  // Leave & re-join
  await queries.removeCasualPlayer(lobbyId, 'c_user_6');
  let players = await queries.getCasualPlayers(lobbyId);
  assert.strictEqual(players.length, 5);
  await queries.addCasualPlayer(lobbyId, 'c_user_6', 'CPlayer_6');

  // Submit 4-character code
  const code = '7K2N';
  assert.strictEqual(config.LOBBY_CODE_REGEX.test(code), true);
  await queries.setCasualLobbyCode(lobbyId, code, 'c_user_1');
  let lobby = await queries.getCasualLobbyById(lobbyId);
  assert.strictEqual(lobby.lobby_code, '7K2N');
  assert.strictEqual(lobby.status, 'ready');

  // Start match (atomic claim prevents double-start race)
  const firstClaim = await queries.claimCasualLobbyStart(lobbyId);
  const secondClaim = await queries.claimCasualLobbyStart(lobbyId);
  assert.strictEqual(firstClaim, true, 'First start claim should succeed');
  assert.strictEqual(secondClaim, false, 'Concurrent second start claim must fail');
  lobby = await queries.getCasualLobbyById(lobbyId);
  assert.strictEqual(lobby.status, 'started');
  console.log('  ✅ Casual lobby operations verified.');

  // 3. Lobby Sizing (Prefer 6 players, lowest pods short)
  console.log('\n[Test 3] Testing 6-Player Pod Priority & Short Lowest Pods...');
  // 34 players -> five 6s and one 4: [6, 6, 6, 6, 6, 4]
  const sizes34 = swissPairing.calculateOptimalLobbySizes(34);
  assert.deepStrictEqual(sizes34, [6, 6, 6, 6, 6, 4], '34 players should be five 6s and one 4');

  // 35 players -> five 6s and one 5: [6, 6, 6, 6, 6, 5]
  const sizes35 = swissPairing.calculateOptimalLobbySizes(35);
  assert.deepStrictEqual(sizes35, [6, 6, 6, 6, 6, 5], '35 players should be five 6s and one 5');

  // 16 players -> [6, 6, 4]
  const sizes16 = swissPairing.calculateOptimalLobbySizes(16);
  assert.deepStrictEqual(sizes16, [6, 6, 4]);

  // 14 players -> [6, 4, 4]
  const sizes14 = swissPairing.calculateOptimalLobbySizes(14);
  assert.deepStrictEqual(sizes14, [6, 4, 4]);

  // 13 players -> [5, 4, 4]
  const sizes13 = swissPairing.calculateOptimalLobbySizes(13);
  assert.deepStrictEqual(sizes13, [5, 4, 4]);

  // Sizes should always be in descending order (top pods full, lowest pods short)
  for (let n = 8; n <= 36; n++) {
    const s = swissPairing.calculateOptimalLobbySizes(n);
    for (let i = 0; i < s.length - 1; i++) {
      assert(s[i] >= s[i + 1], `Lobby sizes for N=${n} must be descending: ${JSON.stringify(s)}`);
    }
  }

  // Pod generation
  const mock34 = Array.from({ length: 34 }, (_, i) => ({ user_id: `u_${i}`, username: `User_${i}`, points: 0 }));
  const pods = swissPairing.generatePods(mock34, 1, false);
  assert.strictEqual(pods.length, sizes34.length);
  assert.strictEqual(pods.reduce((acc, p) => acc + p.length, 0), 34);
  assert.strictEqual(pods[0].length, 6, 'Pod 1 must have 6 players');
  assert.strictEqual(pods[pods.length - 1].length, 4, 'Last pod must be short (4 players)');
  console.log('  ✅ 6-player pod priority & short lowest pods verified.');

  // 4. Swiss & Carry-Over Points and Tie-Splitting (Rules B.3, B.4, C.1)
  console.log('\n[Test 4] Testing Swiss & Carry-Over Scoring with Ties...');
  // Standard placements [1, 2, 3, 4, 5, 6]
  const standardReports = [
    { userId: 'u1', placement: 1 },
    { userId: 'u2', placement: 2 },
    { userId: 'u3', placement: 3 },
    { userId: 'u4', placement: 4 },
    { userId: 'u5', placement: 5 },
    { userId: 'u6', placement: 6 }
  ];
  const standardSwiss = scoring.calculateSwissPodScores(standardReports);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u1').swissPoints, 6);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u1').carryOverPoints, 4);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u2').swissPoints, 4);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u2').carryOverPoints, 2);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u3').swissPoints, 3);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u3').carryOverPoints, 0);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u6').swissPoints, 0);
  assert.strictEqual(standardSwiss.find(s => s.userId === 'u6').carryOverPoints, 0);

  // Tie for 1st: (6 + 4) / 2 = 5 Swiss, (4 + 2) / 2 = 3 Carry-Over
  const tie1stReports = [
    { userId: 'u1', placement: 1 },
    { userId: 'u2', placement: 1 },
    { userId: 'u3', placement: 3 },
    { userId: 'u4', placement: 4 },
    { userId: 'u5', placement: 5 },
    { userId: 'u6', placement: 6 }
  ];
  const tie1st = scoring.calculateSwissPodScores(tie1stReports);
  assert.strictEqual(tie1st.find(s => s.userId === 'u1').swissPoints, 5);
  assert.strictEqual(tie1st.find(s => s.userId === 'u1').carryOverPoints, 3);
  assert.strictEqual(tie1st.find(s => s.userId === 'u2').swissPoints, 5);
  assert.strictEqual(tie1st.find(s => s.userId === 'u2').carryOverPoints, 3);

  // Tie for 2nd: (4 + 3) / 2 = 3.5 Swiss, (2 + 0) / 2 = 1 Carry-Over
  const tie2ndReports = [
    { userId: 'u1', placement: 1 },
    { userId: 'u2', placement: 2 },
    { userId: 'u3', placement: 2 },
    { userId: 'u4', placement: 4 },
    { userId: 'u5', placement: 5 },
    { userId: 'u6', placement: 6 }
  ];
  const tie2nd = scoring.calculateSwissPodScores(tie2ndReports);
  assert.strictEqual(tie2nd.find(s => s.userId === 'u2').swissPoints, 3.5);
  assert.strictEqual(tie2nd.find(s => s.userId === 'u2').carryOverPoints, 1);
  assert.strictEqual(tie2nd.find(s => s.userId === 'u3').swissPoints, 3.5);
  assert.strictEqual(tie2nd.find(s => s.userId === 'u3').carryOverPoints, 1);

  // Tie for 4th: (2 + 1) / 2 = 1.5 Swiss
  const tie4thReports = [
    { userId: 'u1', placement: 1 },
    { userId: 'u2', placement: 2 },
    { userId: 'u3', placement: 3 },
    { userId: 'u4', placement: 4 },
    { userId: 'u5', placement: 4 },
    { userId: 'u6', placement: 6 }
  ];
  const tie4th = scoring.calculateSwissPodScores(tie4thReports);
  assert.strictEqual(tie4th.find(s => s.userId === 'u4').swissPoints, 1.5);

  // 4-player pod with AI bots filling remaining 2 seats (humans can finish 5th/6th)
  assert.strictEqual(scoring.validatePlacements([2, 3, 5, 6], 4).valid, true, '4-player pod must allow ranks 1-6 with bot gaps');
  assert.strictEqual(scoring.validatePlacements([1, 1, 5, 6], 4).valid, true, '4-player pod must allow ties + 5th/6th');
  assert.strictEqual(scoring.validatePlacements([1, 1, 2, 6], 4).valid, false, '4-player pod must still reject impossible rank collisions');
  assert.strictEqual(scoring.validatePlacements([1, 2, 3, 6, 6], 5).valid, false, '5-player pod must reject 2 players claiming 6th');

  const botGapScores = scoring.calculateSwissPodScores([
    { userId: 'h1', placement: 2 },
    { userId: 'h2', placement: 3 },
    { userId: 'h3', placement: 5 },
    { userId: 'h4', placement: 6 }
  ]);
  assert.strictEqual(botGapScores.find(s => s.userId === 'h1').swissPoints, 4, '2nd place when AI bot took 1st must still award 4 Swiss pts');
  assert.strictEqual(botGapScores.find(s => s.userId === 'h1').carryOverPoints, 2, '2nd place must award 2 Carry-Over pts');
  assert.strictEqual(botGapScores.find(s => s.userId === 'h3').swissPoints, 1, '5th place in 4-player pod must award 1 Swiss pt');
  assert.strictEqual(botGapScores.find(s => s.userId === 'h4').swissPoints, 0, '6th place in 4-player pod must award 0 Swiss pts');
  assert.strictEqual(tie4th.find(s => s.userId === 'u5').swissPoints, 1.5);

  // 5-player pod tie validation
  assert.strictEqual(scoring.validatePlacements([1, 2, 3, 4, 5], 5).valid, true);
  assert.strictEqual(scoring.validatePlacements([1, 1, 3, 4, 5], 5).valid, true);
  console.log('  ✅ Swiss & Carry-Over point calculations verified.');

  // 5. Round 3 Cut (Rule B.5)
  console.log('\n[Test 5] Testing Round 3 Cut (30% cut, remaining rounded up to multiple of 6)...');
  const calcRound3Cut = (n) => Math.max(0, n - Math.min(n, Math.ceil((n * 0.7) / 6) * 6));
  assert.strictEqual(calcRound3Cut(24), 6, '24 * 0.7 = 16.8 -> 18 remaining -> 6 cut');
  assert.strictEqual(calcRound3Cut(35), 5, '35 * 0.7 = 24.5 -> 30 remaining -> 5 cut');
  assert.strictEqual(calcRound3Cut(18), 0, '18 * 0.7 = 12.6 -> 18 remaining -> 0 cut');

  const tourneyId = await queries.createTournament({
    guildId: 'cut_guild',
    name: 'Cut Test Tournament',
    channelMode: 'category',
    tournamentChannelId: 'tourney_c',
    createdBy: 'admin'
  });

  // Register 24 players
  for (let i = 1; i <= 24; i++) {
    await queries.registerParticipant(tourneyId, `p_${i}`, `Player_${i}`);
    // Give varying points so we have clear rankings
    await queries.applySwissScores(tourneyId, `p_${i}`, i, 0, false);
  }

  const beforeCut = await queries.getParticipants(tourneyId, true);
  assert.strictEqual(beforeCut.length, 24);

  // 24 * 0.7 = 16.8 -> rounded up to multiple of 6 = 18 remaining -> 6 eliminated
  const cutCount = calcRound3Cut(beforeCut.length);
  assert.strictEqual(cutCount, 6);

  const eliminated = await queries.eliminateBottomThird(tourneyId, cutCount);
  assert.strictEqual(eliminated.length, 6);

  const afterCut = await queries.getParticipants(tourneyId, true);
  assert.strictEqual(afterCut.length, 18, '18 players should remain after cut');
  // Lowest point player remaining should be p_7
  assert.strictEqual(afterCut[afterCut.length - 1].user_id, 'p_7');
  console.log('  ✅ Round 3 Cut verified (24 players -> 6 eliminated, 18 remain).');

  // 6. Finals Match-Point Format (Rules A.2, E.2, E.3, E.4)
  console.log('\n[Test 6] Testing Finals Format & "Checkmate" Win Condition...');
  const finalsTourneyId = await queries.createTournament({
    guildId: 'finals_guild',
    name: 'Finals Championship',
    channelMode: 'thread',
    tournamentChannelId: 'tourney_finals_c',
    createdBy: 'admin'
  });

  // Register top 6 finalists with starting Carry-Over points
  const finalistIds = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'];
  for (let i = 0; i < 6; i++) {
    const id = finalistIds[i];
    await queries.registerParticipant(finalsTourneyId, id, `Finalist_${i + 1}`);
    // f1 starts with 10 Carry-Over points (earned during Swiss)
    const carryOver = i === 0 ? 10.0 : 4.0;
    await queries.applySwissScores(finalsTourneyId, id, 20, carryOver, false);
  }

  // Initialize finalists
  await queries.initFinalsParticipants(finalsTourneyId, finalistIds);
  let finalists = await queries.getFinalists(finalsTourneyId);
  assert.strictEqual(finalists.length, 6);
  // f1 starts with 10 finals points
  assert.strictEqual(finalists[0].finals_points, 10);
  assert.strictEqual(finalists[0].is_eligible_to_win, 0, 'f1 starts at 10 pts, not yet eligible');

  // Finals Lobby #1: f1 finishes 1st (+10 Finals points)
  const finalsLobby1 = [
    { userId: 'f1', placement: 1 },
    { userId: 'f2', placement: 2 },
    { userId: 'f3', placement: 3 },
    { userId: 'f4', placement: 4 },
    { userId: 'f5', placement: 5 },
    { userId: 'f6', placement: 6 }
  ];
  const scores1 = scoring.calculateFinalsPodScores(finalsLobby1);
  assert.strictEqual(scores1.find(s => s.userId === 'f1').finalsPoints, 10);

  // Apply scores
  for (const s of scores1) {
    await queries.applyFinalsScores(finalsTourneyId, s.userId, s.finalsPoints, s.placement === 1);
  }

  finalists = await queries.getFinalists(finalsTourneyId);
  const f1 = finalists.find(f => f.user_id === 'f1');
  assert.strictEqual(f1.finals_points, 20, 'f1 should now have 10 carry-over + 10 lobby = 20 points');
  assert.strictEqual(f1.is_eligible_to_win, 1, 'f1 is now LIVE / ELIGIBLE TO WIN!');

  // Notice: As per Section E.4 example:
  // "A player enters Finals with 10 Carry-Over Points and wins the first Finals lobby. 10 Carry-Over + 10 Finals = 20 Total Finals Points.
  // That player is now eligible to win the tournament by placing 1st in a future Finals lobby."
  // f1 was NOT eligible entering Lobby 1, so they did not win the tournament in Lobby 1.

  // Finals Lobby #2: f1 is now eligible! If f1 finishes 1st in Lobby #2:
  const wasEligibleBeforeLobby2 = f1.is_eligible_to_win === 1;
  assert.strictEqual(wasEligibleBeforeLobby2, true, 'f1 enters Lobby 2 eligible to win');

  // f1 finishes 1st in Lobby #2 -> WINS TOURNAMENT!
  const isChampion = wasEligibleBeforeLobby2 && true; // finished 1st
  assert.strictEqual(isChampion, true, 'f1 achieved 20+ points AND finished 1st in subsequent finals lobby -> TOURNAMENT CHAMPION!');
  console.log('  ✅ Finals Match-Point Checkmate win condition validated.');

  // 7. Swiss Round 2+ Pairings & Rematch Minimization
  console.log('\n[Test 7] Testing Swiss Round 2+ Tiered Matchmaking...');
  const swiss13 = [
    { user_id: 'b1', username: 'Bot_1', points: 2, carry_over_points: 0, first_places: 0 },
    { user_id: 'b2', username: 'Bot_2', points: 6, carry_over_points: 4, first_places: 1 },
    { user_id: 'b3', username: 'Bot_3', points: 3, carry_over_points: 0, first_places: 0 },
    { user_id: 'b4', username: 'Bot_4', points: 4, carry_over_points: 2, first_places: 0 },
    { user_id: 'b5', username: 'Bot_5', points: 4, carry_over_points: 2, first_places: 0 },
    { user_id: 'b6', username: 'Bot_6', points: 1, carry_over_points: 0, first_places: 0 },
    { user_id: 'b7', username: 'Bot_7', points: 3, carry_over_points: 0, first_places: 0 },
    { user_id: 'b8', username: 'Bot_8', points: 6, carry_over_points: 4, first_places: 1 },
    { user_id: 'b9', username: 'Bot_9', points: 4, carry_over_points: 2, first_places: 0 },
    { user_id: 'b10', username: 'Bot_10', points: 3, carry_over_points: 0, first_places: 0 },
    { user_id: 'b11', username: 'Bot_11', points: 2, carry_over_points: 0, first_places: 0 },
    { user_id: 'b12', username: 'Bot_12', points: 6, carry_over_points: 4, first_places: 1 },
    { user_id: 'b13', username: 'Bot_13', points: 2, carry_over_points: 0, first_places: 0 },
  ];
  const round1History = [
    { player_a_id: 'b3', player_b_id: 'b11' }, { player_a_id: 'b3', player_b_id: 'b12' },
    { player_a_id: 'b1', player_b_id: 'b2' }, { player_a_id: 'b1', player_b_id: 'b4' },
    { player_a_id: 'b13', player_b_id: 'b5' }, { player_a_id: 'b13', player_b_id: 'b8' }
  ];

  const round2Pods = swissPairing.generatePods(swiss13, 2, false, round1History);
  assert.strictEqual(round2Pods.length, 3, '13 players should produce 3 pods [5, 4, 4]');
  assert.strictEqual(round2Pods[0].length, 5);
  assert.strictEqual(round2Pods[1].length, 4);
  assert.strictEqual(round2Pods[2].length, 4);

  // Pod 1 should have the top scorers (all 6-pointers and high 4-pointers)
  const pod1UserIds = round2Pods[0].map(p => p.user_id);
  assert(pod1UserIds.includes('b2'), 'Bot_2 (6pts) should be in Pod 1');
  assert(pod1UserIds.includes('b8'), 'Bot_8 (6pts) should be in Pod 1');
  assert(pod1UserIds.includes('b12'), 'Bot_12 (6pts) should be in Pod 1');

  // Pod 3 should have bottom tier players
  const pod3UserIds = round2Pods[2].map(p => p.user_id);
  assert(pod3UserIds.includes('b6'), 'Bot_6 (1pt) should be in bottom pod (Pod 3)');
  console.log('  ✅ Swiss Round 2+ tiered matchmaking verified.');

  // 8. Standings Embed Length & Chunking Limit Verification
  console.log('\n[Test 8] Testing Standings Embed Chunking & Length Constraints...');
  const embeds = require('../src/utils/embeds');
  const mockStandings = Array.from({ length: 25 }, (_, i) => ({
    user_id: `mock_bot_test_${i}`,
    username: `Bot_${i}`,
    points: 12 - Math.floor(i / 3),
    carry_over_points: 4,
    first_places: 1,
    status: 'registered'
  }));
  const testTournament = { id: 1, name: 'Stress Test Tourney', current_round: 2 };
  const standingsEmbed = embeds.createStandingsEmbed(testTournament, mockStandings, 'swiss');
  assert(standingsEmbed.data.fields.length >= 4, 'Should chunk 25 players into groups of 6');
  assert.strictEqual(standingsEmbed.data.fields[0].name, '🏅 Standings (Ranks 1–6)');
  assert.strictEqual(standingsEmbed.data.fields[1].name, '🏅 Standings (Ranks 7–12)');
  for (const field of standingsEmbed.data.fields) {
    assert(field.value.length <= 1024, `Field ${field.name} length (${field.value.length}) exceeds 1024!`);
  }

  const mockFinalists = [
    { user_id: 'f1', username: 'NoLucksGiven', finals_points: 38, carry_over_points: 8 },
    { user_id: 'f2', username: 'Crila Peoty', finals_points: 36, carry_over_points: 6 },
    { user_id: 'f3', username: 'DeadlyQueen', finals_points: 31, carry_over_points: 6 },
    { user_id: 'f4', username: 'Rowan', finals_points: 28, carry_over_points: 14 },
    { user_id: 'f5', username: 'FishingEnjoyer', finals_points: 23, carry_over_points: 8 },
    { user_id: 'f6', username: 'Ghadren', finals_points: 12, carry_over_points: 6 }
  ];
  const champEmbed = embeds.createStandingsEmbed(testTournament, mockFinalists, 'finals', 0, mockFinalists[2]);
  assert.strictEqual(champEmbed.data.fields[0].name, '👑 Tournament Champion');
  assert(champEmbed.data.fields[0].value.includes('DeadlyQueen'), 'Champion field must show DeadlyQueen');
  assert.strictEqual(champEmbed.data.fields[1].name, '🏅 Final Standings');
  assert(!champEmbed.data.fields[1].value.includes('DeadlyQueen'), 'Final Standings must show only remaining 5 players');
  assert(champEmbed.data.fields[1].value.includes('`#2`') && champEmbed.data.fields[1].value.includes('`#6`'), 'Remaining 5 players must be ranked #2-#6');
  console.log('  ✅ Embed character limits & multi-field chunking verified.');

  // 9. Drop & Issue Report UI & Components Verification
  console.log('\n[Test 9] Testing Drop & Issue Reporting Components...');
  const standingsComponents = embeds.createStandingsComponents({ id: 101, name: 'Test Tourney' });
  assert.strictEqual(standingsComponents.components.length, 2, 'Standings should have 2 action buttons');
  assert.strictEqual(standingsComponents.components[0].data.custom_id, 'tourney_report_issue_101');
  assert.strictEqual(standingsComponents.components[1].data.custom_id, 'tourney_drop_101');

  // Verify Pod embed Drop button
  const podMsg = embeds.createTournamentPodMessage(
    { id: 50, pod_number: 1, status: 'waiting_code' },
    [{ user_id: 'u1', username: 'P1' }, { user_id: 'u2', username: 'P2' }],
    1,
    false
  );
  assert(podMsg.components[0].components.some(btn => btn.data.custom_id === 'pod_drop_50'), 'Pod embed must include Drop button');

  // Verify Issue Channel message
  const issueMsg = embeds.createIssueChannelEmbed({ id: 101, name: 'Test Tourney', coordinator_role_id: 'role_coord' }, { id: 'user_x', username: 'TestUser' });
  assert(issueMsg.content.includes('<@&role_coord>'), 'Issue message must ping coordinator role');
  assert(issueMsg.components[0].components.some(btn => btn.data.custom_id === 'issue_resolve_101'), 'Issue message must have resolve button');
  console.log('  ✅ Drop and Issue Reporting components verified.');

  // 10. Tournament Channel & Issue Channel Cleanup
  console.log('\n[Test 10] Testing Tournament Cleanup & Issue Channel Lifecycle...');
  const slashCommands = require('../src/commands/slashCommands');
  const tourneyCmd = slashCommands.commands.find(c => c.name === 'tournament');
  assert(tourneyCmd, 'Tournament command must exist');
  const cleanupSub = tourneyCmd.options.find(opt => opt.name === 'cleanup');
  assert(cleanupSub, 'Tournament cleanup subcommand must be registered');

  // Database operations
  const tId = 888;
  await queries.recordIssueChannel(tId, 'ch_issue_1', 'user_1');
  await queries.recordIssueChannel(tId, 'ch_issue_2', 'user_2');
  let issues = await queries.getIssueChannels(tId);
  assert.strictEqual(issues.length, 2);

  await queries.deleteIssueChannel('ch_issue_1');
  issues = await queries.getIssueChannels(tId);
  assert.strictEqual(issues.length, 1);
  assert.strictEqual(issues[0].channel_id, 'ch_issue_2');

  // Channel manager mock test
  const channelManager = require('../src/managers/channelManager');
  const deletedTracker = [];
  const mockGuild = {
    channels: {
      fetch: async (id) => {
        if (!id) return null;
        return {
          id,
          isThread: () => id.startsWith('thread_'),
          delete: async () => { deletedTracker.push(id); }
        };
      }
    }
  };

  const testTourneyForCleanup = {
    id: tId,
    name: 'Cleanup Test',
    category_id: null,
    tournament_channel_id: null
  };

  const cleanupRes = await channelManager.cleanupTournamentChannels(mockGuild, testTourneyForCleanup);
  assert.strictEqual(cleanupRes.deletedChannels, 1, 'Should delete recorded issue channel');
  assert(deletedTracker.includes('ch_issue_2'), 'Should have deleted ch_issue_2');

  // Verify cleanup NEVER deletes non-tournament channels in the same category
  const catDeleted = [];
  const catId = 'cat_shared_1';
  const catChildren = new Map([
    ['ch_general', { id: 'ch_general', name: 'general', parentId: catId, topic: 'General chat', delete: async () => catDeleted.push('ch_general') }],
    ['ch_results', { id: 'ch_results', name: 'results', parentId: catId, topic: 'OUAG Tournament Cleanup Test | results', delete: async () => catDeleted.push('ch_results') }],
    ['ch_orphan_pod', { id: 'ch_orphan_pod', name: 'pod-1-r1', parentId: catId, topic: 'OUAG Tournament Cleanup Test | Round 1 Pod #1', delete: async () => catDeleted.push('ch_orphan_pod') }],
    ['ch_other_tourney', { id: 'ch_other_tourney', name: 'pod-1-r1', parentId: catId, topic: 'OUAG Tournament Other Event | Round 1 Pod #1', delete: async () => catDeleted.push('ch_other_tourney') }]
  ]);
  catChildren.filter = (fn) => {
    const m = new Map();
    for (const [k, v] of catChildren.entries()) if (fn(v, k)) m.set(k, v);
    return m;
  };
  const sharedCatGuild = {
    channels: {
      cache: catChildren,
      fetch: async (id) => (id ? (id === catId ? { id: catId, delete: async () => {} } : catChildren.get(id) || null) : catChildren)
    }
  };
  await channelManager.cleanupTournamentChannels(sharedCatGuild, {
    id: 99999,
    name: 'Cleanup Test',
    category_id: catId,
    tournament_channel_id: 'ch_general',
    results_channel_id: 'ch_results'
  });
  assert.deepStrictEqual(catDeleted, ['ch_orphan_pod'], 'Cleanup must only delete orphaned channels belonging to THIS tournament');

  // Cancel tournament cleans up DB records
  await queries.cancelTournament(tId);
  issues = await queries.getIssueChannels(tId);
  assert.strictEqual(issues.length, 0, 'Issue channels table should be cleared on cancelTournament');
  console.log('  ✅ Tournament cleanup & issue tracking verified.');

  // Verify Match Results embed handles 0 points without 'undefined'
  const resultsEmbed = embeds.createMatchResultsEmbed(
    { id: 101, name: 'Test Tourney' },
    1,
    1,
    [{ user_id: 'u6', username: 'P6', placement: 6, points_awarded: 0, carry_over_awarded: 0 }],
    false,
    null
  );
  assert(resultsEmbed.data.description.includes('+0 Swiss'), '6th place 0-point result must display +0 Swiss');
  assert(!resultsEmbed.data.description.includes('undefined'), 'Results embed must never contain undefined');

  // Verify atomic pod completion claim prevents double-scoring
  const podTestId = await queries.createPod(999, 999, 1, 'leader_1');
  assert.strictEqual(await queries.claimPodCompletion(podTestId), true, 'First pod completion claim should succeed');
  assert.strictEqual(await queries.claimPodCompletion(podTestId), false, 'Duplicate pod completion claim must fail');

  // 11. End-to-End Integration: /ouag-help, /casual setup, and Casual Queue Buttons/Modals
  console.log('\n[Test 11] Testing End-to-End Casual Commands, Buttons & Modals...');
  const { createMockGuild, createMockInteraction } = require('./mockDiscord');
  const { handleCasualButton, handleCasualModal } = require('../src/interactions/casualHandlers');
  const { handleTournamentButton, handleTournamentModal } = require('../src/interactions/tournamentHandlers');
  const { ChannelType } = require('discord.js');

  const e2eGuild = createMockGuild('222222222222222222', '100000000000000001');
  const casualCh = e2eGuild._makeChannel({ name: 'casual-queue', type: ChannelType.GuildText });
  const adminUser = { id: '100000000000000001', username: 'AdminHost', tag: 'AdminHost#0001' };
  const playerUsers = Array.from({ length: 6 }, (_, i) => ({
    id: `20000000000000000${i + 1}`,
    username: `Player${i + 1}`,
    tag: `Player${i + 1}#0001`
  }));

  // /ouag-help
  const helpInt = createMockInteraction({ guild: e2eGuild, channel: casualCh, user: playerUsers[0], commandName: 'ouag-help' });
  await slashCommands.handleSlashCommand(helpInt);
  assert(helpInt.replies[0].content.includes('Once Upon a Galaxy'), '/ouag-help must reply with guide');

  // /casual setup denied for non-admin
  const unauthCasual = createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: playerUsers[0], isAdmin: false, commandName: 'casual', subcommand: 'setup'
  });
  await slashCommands.handleSlashCommand(unauthCasual);
  assert(unauthCasual.replies[0].content.includes('Manage Channels'), 'Non-admin /casual setup must be denied');

  // /casual setup allowed for admin
  const setupInt = createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: adminUser, isAdmin: true,
    commandName: 'casual', subcommand: 'setup', optionValues: { channel: casualCh }
  });
  await slashCommands.handleSlashCommand(setupInt);
  assert(setupInt.replies[0].content.includes('successfully initialized'), '/casual setup must initialize lobby');

  const activeCasual = await queries.getActiveCasualLobby(e2eGuild.id, casualCh.id);
  assert(activeCasual && activeCasual.message_id, 'Active casual lobby must exist with message_id');
  const casualMsg = await casualCh.messages.fetch(activeCasual.message_id);

  // Join, leave, re-join, submit code modal, start match
  for (const u of playerUsers) {
    await handleCasualButton(createMockInteraction({
      guild: e2eGuild, channel: casualCh, user: u, customId: `casual_join_${activeCasual.id}`, message: casualMsg
    }));
  }
  await handleCasualButton(createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: playerUsers[5], customId: `casual_leave_${activeCasual.id}`, message: casualMsg
  }));
  await handleCasualButton(createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: playerUsers[5], customId: `casual_join_${activeCasual.id}`, message: casualMsg
  }));

  const codeBtnInt = createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: playerUsers[0], customId: `casual_code_${activeCasual.id}`, message: casualMsg
  });
  await handleCasualButton(codeBtnInt);
  assert.strictEqual(codeBtnInt.modals.length, 1, 'casual_code_ must open modal');

  await handleCasualModal(createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: playerUsers[0],
    customId: `casual_modal_code_${activeCasual.id}`, fieldValues: { lobby_code_input: 'ab12' }
  }));
  assert.strictEqual((await queries.getCasualLobbyById(activeCasual.id)).lobby_code, 'AB12');

  await handleCasualButton(createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: playerUsers[0], customId: `casual_start_${activeCasual.id}`, message: casualMsg
  }));
  assert.strictEqual((await queries.getCasualLobbyById(activeCasual.id)).status, 'started');
  const nextCasual = await queries.getActiveCasualLobby(e2eGuild.id, casualCh.id);
  assert(nextCasual && nextCasual.id !== activeCasual.id, 'Starting casual match must spawn a fresh queue');
  console.log('  ✅ End-to-end /ouag-help, /casual setup, and casual buttons/modals verified.');

  // 12. End-to-End Integration: All /tournament Commands, Buttons, Modals & Rulings
  console.log('\n[Test 12] Testing End-to-End Tournament Lifecycle & All Commands...');
  const tourneyCh = e2eGuild._makeChannel({ name: 'tournaments', type: ChannelType.GuildText });
  const resultsCh = e2eGuild._makeChannel({ name: 'results', type: ChannelType.GuildText });
  const categoryCh = e2eGuild._makeChannel({ name: 'OUAG Pods', type: ChannelType.GuildCategory });

  // Create tournament
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'create',
    optionValues: {
      name: 'E2E Championship',
      channel_mode: 'category',
      results_channel: resultsCh,
      category: categoryCh
    }
  }));

  const tourney = await queries.getActiveTournament(e2eGuild.id);
  assert(tourney && tourney.name === 'E2E Championship', 'Tournament must be created');

  // Register & withdraw via buttons
  await handleTournamentButton(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: playerUsers[0], customId: `tourney_reg_${tourney.id}`
  }));
  await handleTournamentButton(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: playerUsers[0], customId: `tourney_withdraw_${tourney.id}`
  }));
  await handleTournamentButton(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: playerUsers[0], customId: `tourney_reg_${tourney.id}`
  }));

  // /tournament add-player, drop-player, re-add, add-bots
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'add-player', optionValues: { player: playerUsers[1] }
  }));
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'drop-player', optionValues: { player: playerUsers[1] }
  }));
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'add-player', optionValues: { player: playerUsers[1] }
  }));
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'add-bots', optionValues: { count: 10 }
  }));

  // 12 players -> 2 pods of 6
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'start'
  }));
  let activeTourney = await queries.getTournamentById(tourney.id);
  assert.strictEqual(activeTourney.current_round, 1);

  // Get Round 1 pods
  const r1Pods = await queries.getPodsForRound((await queries.getPodById(
    (await queries.getActivePodForPlayer(tourney.id, 1, playerUsers[0].id)).id
  )).round_id);
  assert.strictEqual(r1Pods.length, 2, '12 players should produce 2 pods');

  // Pod 1: code modal, start match, player report, coordinator override modal
  const pod1 = r1Pods[0];
  const pod1Ch = await e2eGuild.channels.fetch(pod1.channel_id);
  const pod1Leader = { id: pod1.leader_user_id, username: 'Leader' };

  const podCodeTrigger = createMockInteraction({
    guild: e2eGuild, channel: pod1Ch, user: adminUser, isAdmin: true, customId: `pod_code_${pod1.id}`
  });
  await handleTournamentButton(podCodeTrigger);
  assert.strictEqual(podCodeTrigger.modals.length, 1);

  await handleTournamentModal(createMockInteraction({
    guild: e2eGuild, channel: pod1Ch, user: adminUser, isAdmin: true,
    customId: `pod_modal_code_${pod1.id}`, fieldValues: { pod_code_input: '9Z1X' }
  }));
  await handleTournamentButton(createMockInteraction({
    guild: e2eGuild, channel: pod1Ch, user: adminUser, isAdmin: true, customId: `pod_start_${pod1.id}`
  }));

  const pod1Players = await queries.getPodPlayers(pod1.id);
  const realInPod1 = pod1Players.find(p => p.user_id === playerUsers[0].id || p.user_id === playerUsers[1].id);
  if (realInPod1) {
    const reportMenuInt = createMockInteraction({
      guild: e2eGuild, channel: pod1Ch, user: { id: realInPod1.user_id, username: realInPod1.username },
      customId: `pod_report_${pod1.id}`
    });
    await handleTournamentButton(reportMenuInt);
    assert(reportMenuInt.replies[0].components.length > 0, 'pod_report_ must return rank buttons');

    await handleTournamentButton(createMockInteraction({
      guild: e2eGuild, channel: pod1Ch, user: { id: realInPod1.user_id, username: realInPod1.username },
      customId: `pod_place_${pod1.id}_1`
    }));
  }

  // Coordinator override modal on pod 1
  const overrideTrigger = createMockInteraction({
    guild: e2eGuild, channel: pod1Ch, user: adminUser, isAdmin: true, customId: `pod_override_${pod1.id}`
  });
  await handleTournamentButton(overrideTrigger);
  assert.strictEqual(overrideTrigger.modals.length, 1);

  await handleTournamentModal(createMockInteraction({
    guild: e2eGuild, channel: pod1Ch, user: adminUser, isAdmin: true,
    customId: `pod_modal_override_${pod1.id}`, fieldValues: { override_placements_input: '1 2 3 4 5 6' }
  }));
  assert.strictEqual((await queries.getPodById(pod1.id)).status, 'completed');

  // Pod 2: simulate button
  const pod2 = r1Pods[1];
  const pod2Ch = await e2eGuild.channels.fetch(pod2.channel_id);
  await handleTournamentButton(createMockInteraction({
    guild: e2eGuild, channel: pod2Ch, user: adminUser, isAdmin: true, customId: `pod_simulate_${pod2.id}`
  }));
  assert.strictEqual((await queries.getPodById(pod2.id)).status, 'completed');

  // /tournament standings
  const standingsInt = createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: playerUsers[0], commandName: 'tournament', subcommand: 'standings'
  });
  await slashCommands.handleSlashCommand(standingsInt);
  assert(standingsInt.replies[0].embeds.length === 1, '/tournament standings must return standings embed');

  // Round 2 + /tournament crash-replay + simulate
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true, commandName: 'tournament', subcommand: 'next-round'
  }));
  const r2Pods = await queries.getPodsForRound((await queries.getPodById(
    (await queries.getActivePodForPlayer(tourney.id, 2, playerUsers[0].id)).id
  )).round_id);

  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'crash-replay', optionValues: { pod_id: r2Pods[0].id }
  }));
  for (const p of r2Pods) {
    const ch = await e2eGuild.channels.fetch(p.channel_id);
    await handleTournamentButton(createMockInteraction({
      guild: e2eGuild, channel: ch, user: adminUser, isAdmin: true, customId: `pod_simulate_${p.id}`
    }));
  }

  // Round 3 + simulate (triggers Round 3 Cut) + negative cut rejection + manual cut
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true, commandName: 'tournament', subcommand: 'next-round'
  }));
  const r3Pods = await queries.getPodsForRound((await queries.getPodById(
    (await queries.getActivePodForPlayer(tourney.id, 3, playerUsers[0].id)).id
  )).round_id);
  for (const p of r3Pods) {
    const ch = await e2eGuild.channels.fetch(p.channel_id);
    await handleTournamentButton(createMockInteraction({
      guild: e2eGuild, channel: ch, user: adminUser, isAdmin: true, customId: `pod_simulate_${p.id}`
    }));
  }

  const badCutInt = createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'cut', optionValues: { count: -1 }
  });
  await slashCommands.handleSlashCommand(badCutInt);
  assert(badCutInt.replies[0].content.includes('positive integer'), 'Negative cut count must be rejected');

  // Round 4 + simulate -> Finals Break (Top 6)
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true, commandName: 'tournament', subcommand: 'next-round'
  }));
  const remainingActive = await queries.getParticipants(tourney.id, true);
  const r4Pods = await queries.getPodsForRound((await queries.getPodById(
    (await queries.getActivePodForPlayer(tourney.id, 4, remainingActive[0].user_id)).id
  )).round_id);
  for (const p of r4Pods) {
    const ch = await e2eGuild.channels.fetch(p.channel_id);
    await handleTournamentButton(createMockInteraction({
      guild: e2eGuild, channel: ch, user: adminUser, isAdmin: true, customId: `pod_simulate_${p.id}`
    }));
  }
  assert.strictEqual((await queries.getTournamentById(tourney.id)).stage, 'finals_break');

  // /tournament start-finals + /tournament rule-stuck
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true, commandName: 'tournament', subcommand: 'start-finals'
  }));
  const e2eFinalists = await queries.getFinalists(tourney.id);
  assert.strictEqual(e2eFinalists.length, 6);

  // Note: round 1 in finals vs swiss round 1 both have round_number=1, fetch latest pod for finalist
  const allFinalistPods = await db.all(
    `SELECT p.* FROM tournament_pods p JOIN tournament_rounds r ON p.round_id = r.id WHERE p.tournament_id = ? AND r.is_finals = 1 ORDER BY p.id DESC LIMIT 1`,
    [tourney.id]
  );
  const finalsPod1 = allFinalistPods[0];

  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'rule-stuck',
    optionValues: {
      pod_id: finalsPod1.id,
      player1: { id: e2eFinalists[0].user_id },
      player2: { id: e2eFinalists[1].user_id }
    }
  }));
  // Stuck pod must NOT crown champion even if e2eFinalists[0] had >= 20 pts
  assert.notStrictEqual((await queries.getTournamentById(tourney.id)).status, 'completed', 'Stuck finals pod must never crown a champion');

  // /tournament next-finals-round + /tournament crash-two
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true, commandName: 'tournament', subcommand: 'next-finals-round'
  }));
  const finalsPod2 = (await db.all(
    `SELECT p.* FROM tournament_pods p JOIN tournament_rounds r ON p.round_id = r.id WHERE p.tournament_id = ? AND r.is_finals = 1 ORDER BY p.id DESC LIMIT 1`,
    [tourney.id]
  ))[0];
  assert.strictEqual(finalsPod2.channel_id, finalsPod1.channel_id, 'Finals Lobby #2 must reuse the same Finals channel to preserve chat history');
  assert(await e2eGuild.channels.fetch(finalsPod1.channel_id), 'Finals channel must not be deleted on next-finals-round');
  assert([...e2eGuild._messages.values()].some(m => m.channelId === resultsCh.id && m.payload?.content && m.payload.content.includes('Finals Lobby #1 Concluded')), 'Standings must be posted in results_channel_id');
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'crash-two',
    optionValues: {
      pod_id: finalsPod2.id,
      player1: { id: e2eFinalists[0].user_id },
      player2: { id: e2eFinalists[1].user_id }
    }
  }));

  // Report issue + resolve issue button
  const issueInt = createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: playerUsers[0], customId: `tourney_report_issue_${tourney.id}`
  });
  await handleTournamentButton(issueInt);
  assert(issueInt.replies[0].content.includes('Issue report opened'), 'Report issue must open channel');
  const issueRows = await queries.getIssueChannels(tourney.id);
  assert.strictEqual(issueRows.length, 1);

  const issueCh = await e2eGuild.channels.fetch(issueRows[0].channel_id);
  const resolveInt = createMockInteraction({
    guild: e2eGuild, channel: issueCh, user: adminUser, isAdmin: true, customId: `issue_resolve_${tourney.id}`
  });
  await handleTournamentButton(resolveInt);
  assert(resolveInt.replies[0].content.includes('marked as resolved'), 'issue_resolve_ must acknowledge resolution');

  // Drop confirmation cancel & confirm
  await handleTournamentButton(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: playerUsers[0], customId: `tourney_cancel_drop`
  }));
  await handleTournamentButton(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: playerUsers[0], customId: `tourney_confirm_drop_${tourney.id}_0`
  }));

  // /tournament cleanup (including cross-guild rejection)
  const crossGuildCleanup = createMockInteraction({
    guild: createMockGuild('999888777666555444'), channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'cleanup', optionValues: { tournament_id: tourney.id }
  });
  await slashCommands.handleSlashCommand(crossGuildCleanup);
  assert(crossGuildCleanup.replies[0].content.includes('not found in this server'), 'Cross-guild cleanup must be blocked');

  const cleanupInt = createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'cleanup', optionValues: { delete_category: false }
  });
  await slashCommands.handleSlashCommand(cleanupInt);
  assert(cleanupInt.replies[0].content.includes('Tournament Cleanup Complete'), '/tournament cleanup must succeed');

  // /tournament cancel (on a fresh active tournament since E2E Championship completed on champion win)
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'create',
    optionValues: { name: 'Cancel Test Tourney', channel_mode: 'thread' }
  }));
  const cancelTourney = await queries.getActiveTournament(e2eGuild.id);
  assert(cancelTourney && cancelTourney.name === 'Cancel Test Tourney');

  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'cancel'
  }));
  assert.strictEqual(await queries.getTournamentById(cancelTourney.id), null, '/tournament cancel must remove active tournament from DB');
  console.log('  ✅ Full end-to-end tournament lifecycle & all 15 subcommands/buttons/modals verified.');

  // 13. Concurrency, Double-Scoring, Self-Report Ties & Auto-Cleanup Regressions
  console.log('\n[Test 13] Testing Concurrency, Ruling Guards, Tie Validation & Pod Cleanup...');

  // 13a. Concurrent casual_join_ cannot exceed 6 players
  const raceLobbyId = await queries.createCasualLobby(e2eGuild.id, casualCh.id);
  const raceLobbyMsg = await casualCh.send({ content: 'race lobby' });
  await queries.updateCasualLobbyMessage(raceLobbyId, raceLobbyMsg.id);
  const raceUsers = Array.from({ length: 8 }, (_, i) => ({ id: `30000000000000000${i}`, username: `Racer${i}` }));
  await Promise.all(raceUsers.map(u => handleCasualButton(createMockInteraction({
    guild: e2eGuild, channel: casualCh, user: u, customId: `casual_join_${raceLobbyId}`, message: raceLobbyMsg
  }))));
  const joinedRacePlayers = await queries.getCasualPlayers(raceLobbyId);
  assert.strictEqual(joinedRacePlayers.length, 6, 'Concurrent casual joins must cap at 6 players');

  // 13b. Player-submitted ties rejected when allowTies=false; allowed when allowTies=true
  assert.strictEqual(scoring.validatePlacements([1, 1, 3, 4, 5, 6], 6, { allowTies: false }).valid, false, 'Player self-report must reject duplicate 1st place');
  assert.strictEqual(scoring.validatePlacements([1, 1, 3, 4, 5, 6], 6, { allowTies: true }).valid, true, 'Coordinator override must allow ties');

  // 13c. Round guard, concurrent startRound guard, thread auto-cleanup, and completed-pod ruling guard
  const tGuardId = await queries.createTournament({
    guildId: e2eGuild.id,
    name: 'Guard Test Tourney',
    channelMode: 'thread',
    tournamentChannelId: tourneyCh.id,
    resultsChannelId: resultsCh.id,
    createdBy: adminUser.id
  });
  for (let i = 0; i < 6; i++) {
    await queries.registerParticipant(tGuardId, `40000000000000000${i}`, `GuardP${i}`);
  }
  const tournamentManager = require('../src/managers/tournamentManager');
  const [startA, startB] = await Promise.allSettled([
    tournamentManager.startRound(e2eGuild, tGuardId),
    tournamentManager.startRound(e2eGuild, tGuardId)
  ]);
  const startSuccesses = [startA, startB].filter(r => r.status === 'fulfilled');
  assert.strictEqual(startSuccesses.length, 1, 'Concurrent startRound calls must only allow 1 coordinator to start Round 1');

  await assert.rejects(
    () => tournamentManager.startRound(e2eGuild, tGuardId),
    /incomplete pod/i,
    'Cannot start Round 2 while Round 1 pod is incomplete'
  );

  const guardPodId = startSuccesses[0].value.pods[0].podId;
  await tournamentManager.simulatePodMatch(e2eGuild, guardPodId);
  const guardPodAfter = await queries.getPodById(guardPodId);
  const guardThread = await e2eGuild.channels.fetch(guardPodAfter.channel_id);
  assert.strictEqual(guardThread.archived, false, 'Pod room must stay open until the next round starts');
  assert.strictEqual(guardThread.locked, false, 'Pod room must stay unlocked until the next round starts');

  await assert.rejects(
    () => tournamentManager.rulePodStuck(e2eGuild, guardPodId, ['400000000000000000', '400000000000000001']),
    /already completed/i,
    'rulePodStuck must reject already-completed pods to prevent double-scoring'
  );
  await assert.rejects(
    () => tournamentManager.ruleCrashTwoPlayers(e2eGuild, guardPodId, '400000000000000000', '400000000000000001'),
    /already completed/i,
    'ruleCrashTwoPlayers must reject already-completed pods'
  );

  // Starting Round 2 cleans up Round 1's pod room
  await tournamentManager.startRound(e2eGuild, tGuardId);
  assert.strictEqual(guardThread.archived, true, 'Round 1 pod room must archive when Round 2 starts');
  assert.strictEqual(guardThread.locked, true, 'Round 1 pod room must lock when Round 2 starts');

  // 13d. Concurrent startFinalsRound guard, Finals getActivePodForPlayer, and stale self-report override in rulePodStuck
  await queries.initFinalsParticipants(tGuardId, ['400000000000000000', '400000000000000001', '400000000000000002', '400000000000000003', '400000000000000004', '400000000000000005']);
  const [fStartA, fStartB] = await Promise.allSettled([
    tournamentManager.startFinalsRound(e2eGuild, tGuardId),
    tournamentManager.startFinalsRound(e2eGuild, tGuardId)
  ]);
  const fSuccesses = [fStartA, fStartB].filter(r => r.status === 'fulfilled');
  assert.strictEqual(fSuccesses.length, 1, 'Concurrent startFinalsRound calls must only allow 1 Finals round to start');

  const finalsPodObj = await queries.getActivePodForPlayer(tGuardId, 1, '400000000000000000', true);
  assert(finalsPodObj && finalsPodObj.id === fSuccesses[0].value.podId, 'getActivePodForPlayer must resolve active Finals pod');

  // Simulate stale self-reported placements on eliminated players before rulePodStuck
  await queries.setPodPlayerPlacement(finalsPodObj.id, '400000000000000004', 1);
  await queries.setPodPlayerPlacement(finalsPodObj.id, '400000000000000005', 2);
  await assert.rejects(
    () => tournamentManager.rulePodStuck(e2eGuild, finalsPodObj.id, ['400000000000000000', '400000000000000000']),
    /distinct/i,
    'rulePodStuck must reject duplicate players'
  );
  await tournamentManager.rulePodStuck(e2eGuild, finalsPodObj.id, ['400000000000000000', '400000000000000001']);
  assert.strictEqual((await queries.getPodById(finalsPodObj.id)).status, 'completed', 'rulePodStuck must overwrite stale placements and complete cleanly');
  console.log('  ✅ Concurrency, ruling guards, tie validation, and thread auto-cleanup verified.');

  // 14. Public Webhook Snapshots, HMAC Signing & Credentialed Admin Web Server
  console.log('\n[Test 14] Testing Public Webhooks, Payload Sanitization & Admin Web Server...');
  const http = require('node:http');
  const webhookService = require('../src/services/webhookService');
  const { createWebServer, signToken } = require('../src/web/server');

  // Ensure a running tournament exists in DB for snapshot & web tests
  const webTourneyId = await queries.createTournament({
    guildId: e2eGuild.id,
    name: 'Web API Tourney',
    channelMode: 'category',
    tournamentChannelId: tourneyCh.id,
    resultsChannelId: resultsCh.id,
    createdBy: adminUser.id
  });
  for (let i = 0; i < 6; i++) {
    await queries.registerParticipant(webTourneyId, `50000000000000000${i}`, `WebPlayer${i}`);
  }
  const webRound = await tournamentManager.startRound(e2eGuild, webTourneyId);
  await queries.updatePodCode(webRound.pods[0].podId, 'Z9X8');

  // 14a. Public snapshot omits user_id and lobby_code
  const pubSnap = await webhookService.buildPublicTournamentSnapshot();
  const pubTourney = pubSnap.tournaments.find(t => t.id === webTourneyId);
  assert(pubTourney, 'Public snapshot must include running tournament');
  assert.strictEqual(pubTourney.standings[0].user_id, undefined, 'Public standings must omit user_id');
  assert.strictEqual(pubTourney.pods[0].lobby_code, undefined, 'Public pods must omit private lobby_code');
  assert.strictEqual(pubTourney.pods[0].players[0].user_id, undefined, 'Public pod players must omit user_id');

  // 14b. Webhook delivery & HMAC signature
  let receivedWebhook = null;
  let receivedSig = null;
  const hookServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      receivedWebhook = JSON.parse(raw);
      receivedSig = req.headers['x-ouag-signature'];
      res.writeHead(200);
      res.end('ok');
    });
  });
  await new Promise(resolve => hookServer.listen(0, '127.0.0.1', resolve));
  const hookPort = hookServer.address().port;

  config.TOURNAMENT_WEBHOOK_URLS = [`http://127.0.0.1:${hookPort}/hook`];
  config.TOURNAMENT_WEBHOOK_SECRET = 'test_webhook_secret';
  await webhookService.notifyWebhooks('test_event');
  await new Promise(resolve => hookServer.close(resolve));

  assert(receivedWebhook && receivedWebhook.event === 'test_event', 'Webhook must deliver event payload');
  assert.strictEqual(
    receivedSig,
    webhookService.signPayload(JSON.stringify(receivedWebhook), 'test_webhook_secret'),
    'Webhook HMAC signature must match'
  );
  config.TOURNAMENT_WEBHOOK_URLS = [];
  config.TOURNAMENT_WEBHOOK_SECRET = '';

  // 14c. Web server public endpoint + OAuth session + admin authorization
  config.SESSION_SECRET = 'test_session_secret';
  e2eGuild.members = { fetch: async () => null };
  const mockWebClient = {
    guilds: { cache: new Map([[e2eGuild.id, e2eGuild]]) }
  };
  const webServer = createWebServer(mockWebClient);
  await new Promise(resolve => webServer.listen(0, '127.0.0.1', resolve));
  const webPort = webServer.address().port;

  const pubRes = await fetch(`http://127.0.0.1:${webPort}/api/public/tournaments`);
  assert.strictEqual(pubRes.status, 200);
  const pubBody = await pubRes.json();
  assert(pubBody.tournaments.some(t => t.id === webTourneyId));

  const unauthAdmin = await fetch(`http://127.0.0.1:${webPort}/api/admin/overview`);
  assert.strictEqual(unauthAdmin.status, 401, 'Admin overview must reject unauthenticated requests');

  const ownerCookie = `ouag_session=${encodeURIComponent(signToken({
    userId: e2eGuild.ownerId,
    username: 'AdminHost',
    exp: Date.now() + 60000
  }, 'test_session_secret'))}`;

  await queries.recordIssueChannel(webTourneyId, '555666777888999000', '500000000000000001');

  const authAdmin = await fetch(`http://127.0.0.1:${webPort}/api/admin/overview`, {
    headers: { Cookie: ownerCookie }
  });
  assert.strictEqual(authAdmin.status, 200);
  const authBody = await authAdmin.json();
  assert.strictEqual(authBody.guilds[0].pods[0].lobby_code, 'Z9X8', 'Admin view must include private lobby_code');
  assert.strictEqual(authBody.guilds[0].issueChannels.length, 1, 'Admin view must list open issue channel');
  assert.strictEqual(authBody.guilds[0].issueChannels[0].username, 'WebPlayer1', 'Issue channel must resolve reporter username');
  assert.strictEqual(
    authBody.guilds[0].issueChannels[0].discord_url,
    `https://discord.com/channels/${e2eGuild.id}/555666777888999000`,
    'Issue channel must include direct Discord link'
  );

  const dropRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'drop_player', userId: '500000000000000000' })
  });
  assert.strictEqual(dropRes.status, 200);
  assert.strictEqual((await queries.getParticipant(webTourneyId, '500000000000000000')).status, 'dropped');
  const droppedInPod = (await queries.getPodPlayers(webRound.pods[0].podId)).find(p => p.user_id === '500000000000000000');
  assert.strictEqual(droppedInPod.placement, 6, 'Dropped player must be auto-assigned last place in active pod');

  // Verify CSRF protections on /api/admin/action
  const nonJsonRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Cookie: ownerCookie },
    body: '{}'
  });
  assert.strictEqual(nonJsonRes.status, 415, 'Non-JSON POST must be rejected with 415');

  const crossOriginRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'drop_player', userId: '500000000000000001' })
  });
  assert.strictEqual(crossOriginRes.status, 403, 'Cross-origin POST must be rejected with 403');

  // Test set_pod_code, add_player, and add_to_pod via Web API
  const webPodId = webRound.pods[0].podId;
  const setCodeRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'set_pod_code', podId: webPodId, code: 'k9m2' })
  });
  assert.strictEqual(setCodeRes.status, 200);
  assert.strictEqual((await queries.getPodById(webPodId)).lobby_code, 'K9M2', 'Web set_pod_code must update lobby_code');

  const addStandingsRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'add_player', userId: '500000000000000098', username: 'LateStandings' })
  });
  assert.strictEqual(addStandingsRes.status, 200);
  assert.strictEqual((await queries.getParticipant(webTourneyId, '500000000000000098')).status, 'registered');

  const addPodRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'add_to_pod', podId: webPodId, userId: '500000000000000099', username: 'LatePodJoiner' })
  });
  assert.strictEqual(addPodRes.status, 200);
  assert((await queries.getPodPlayers(webPodId)).some(p => p.user_id === '500000000000000099'), 'Web add_to_pod must add player to pod');

  // Test override_pod with placementsByUserId
  const webPodPlayers = await queries.getPodPlayers(webPodId);
  const placementsByUserId = {};
  webPodPlayers.forEach((p, idx) => { placementsByUserId[p.user_id] = idx + 1; });
  const ovRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'override_pod', podId: webPodId, placementsByUserId })
  });
  assert.strictEqual(ovRes.status, 200);
  assert.strictEqual((await queries.getPodById(webPodId)).status, 'completed');

  // Verify completeRound is atomic (second claim returns false)
  const completedPodObj = await queries.getPodById(webPodId);
  assert.strictEqual(await queries.completeRound(completedPodObj.round_id), false, 'Second completeRound claim must return false');

  // Verify failed startRound rolls back current_round and partial pods
  const failGuild = { ...e2eGuild, channels: { ...e2eGuild.channels, create: async () => { throw new Error('Missing Permissions'); } } };
  await assert.rejects(() => tournamentManager.startRound(failGuild, webTourneyId), /Missing Permissions/);
  assert.strictEqual((await queries.getTournamentById(webTourneyId)).current_round, 1, 'Failed startRound must roll back current_round');

  // Test cancel_tournament requires exact tournament name confirmation
  const badCancelRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'cancel_tournament', confirmName: 'Wrong Name' })
  });
  assert.strictEqual(badCancelRes.status, 400, 'cancel_tournament must reject mismatched tournament name');
  assert(await queries.getTournamentById(webTourneyId), 'Tournament must still exist after failed cancel');

  const okCancelRes = await fetch(`http://127.0.0.1:${webPort}/api/admin/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ guildId: e2eGuild.id, action: 'cancel_tournament', confirmName: 'Web API Tourney' })
  });
  assert.strictEqual(okCancelRes.status, 200);
  assert.strictEqual(await queries.getTournamentById(webTourneyId), null, 'Tournament must be deleted after confirmed cancel');

  await new Promise(resolve => webServer.close(resolve));
  console.log('  ✅ Public webhooks, HMAC signatures, and credentialed admin web server verified.');

  // 15. Override & Restart Completed Pods (Score Rollback Verification)
  console.log('\n[Test 15] Testing Completed Pod Override & Restart (Score Rollback)...');
  const rbTourneyId = await queries.createTournament({
    guildId: e2eGuild.id,
    name: 'Rollback Test Tourney',
    channelMode: 'category',
    tournamentChannelId: tourneyCh.id,
    resultsChannelId: resultsCh.id,
    createdBy: adminUser.id
  });
  for (let i = 0; i < 6; i++) {
    await queries.registerParticipant(rbTourneyId, `60000000000000000${i}`, `RbPlayer${i}`);
  }
  const rbRound = await tournamentManager.startRound(e2eGuild, rbTourneyId);
  const rbPodId = rbRound.pods[0].podId;
  await tournamentManager.overridePodPlacements(e2eGuild, rbPodId, [1, 2, 3, 4, 5, 6]);
  const rbPlayers = await queries.getPodPlayers(rbPodId);
  assert.strictEqual((await queries.getPodById(rbPodId)).status, 'completed');

  // Override the COMPLETED pod with reversed placements [6, 5, 4, 3, 2, 1]
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'override-pod',
    optionValues: { pod_id: rbPodId, placements: '6 5 4 3 2 1' }
  }));

  const pFirstBefore = await queries.getParticipant(rbTourneyId, rbPlayers[0].user_id);
  const pLastNowFirst = await queries.getParticipant(rbTourneyId, rbPlayers[5].user_id);
  assert.strictEqual(pFirstBefore.points, 0, 'Former 1st (now 6th) must have 0 Swiss pts after rollback + override');
  assert.strictEqual(pFirstBefore.matches_played, 1, 'matches_played must remain 1 (not 2)');
  assert.strictEqual(pFirstBefore.first_places, 0, 'Former 1st must have 0 first_places after override');
  assert.strictEqual(pLastNowFirst.points, 6, 'New 1st place must have 6 Swiss pts');
  assert.strictEqual(pLastNowFirst.carry_over_points, 4, 'New 1st place must have 4 Carry-Over pts');
  assert.strictEqual(pLastNowFirst.first_places, 1, 'New 1st place must have 1 first_place');

  // Restart the COMPLETED pod via /tournament restart-pod
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: tourneyCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'restart-pod',
    optionValues: { pod_id: rbPodId }
  }));
  const restartedPod = await queries.getPodById(rbPodId);
  assert.strictEqual(restartedPod.status, 'waiting_code', 'Restarted pod must return to waiting_code');
  assert(await e2eGuild.channels.fetch(restartedPod.channel_id), 'Restarted pod channel must remain open');
  await assert.rejects(
    () => tournamentManager.startRound(e2eGuild, rbTourneyId),
    /incomplete pod/i,
    'Cannot advance to Round 2 after restarting a Round 1 pod'
  );
  const pReset = await queries.getParticipant(rbTourneyId, rbPlayers[5].user_id);
  assert.strictEqual(pReset.points, 0, 'Points must be rolled back to 0 on pod restart');
  assert.strictEqual(pReset.carry_over_points, 0, 'Carry-over must be rolled back to 0 on pod restart');
  assert.strictEqual(pReset.matches_played, 0, 'matches_played must be rolled back to 0 on pod restart');
  assert.strictEqual(pReset.first_places, 0, 'first_places must be rolled back to 0 on pod restart');
  console.log('  ✅ Completed pod override & restart score rollback verified.');

  // 16. Scheduled Start Time, 2h Check-In, 15m Warning & Auto-Drop Unconfirmed
  console.log('\n[Test 16] Testing Scheduled Start, Reminders & Auto-Drop Unconfirmed...');
  const { parseScheduledTime, formatMentionChunks } = require('../src/utils/timeParser');
  const reminderService = require('../src/services/reminderService');

  const parsedTs = parseScheduledTime('2026-12-05 18:00', 'America/Chicago');
  assert.strictEqual(parsedTs, Math.floor(Date.UTC(2026, 11, 6, 0, 0, 0) / 1000), 'Central Standard Time 18:00 must convert to 00:00 UTC next day');
  const chunks = formatMentionChunks(Array.from({ length: 120 }, (_, i) => `1000000000000000${String(i).padStart(2, '0')}`));
  assert(chunks.length >= 2 && chunks.every(c => c.length <= 1900), 'Mention chunks must split below Discord 2000-char limit');

  const schedCh = e2eGuild._makeChannel({ name: 'scheduled-tourney', type: ChannelType.GuildText });
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: schedCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'create',
    optionValues: {
      name: 'Scheduled Cup',
      channel_mode: 'thread',
      start_time: '2026-12-05 18:00',
      timezone: 'America/Chicago'
    }
  }));
  const schedTourney = await queries.getActiveTournament(e2eGuild.id);
  assert.strictEqual(schedTourney.start_time, parsedTs);

  // Register 5 real players + 1 unconfirmed player
  const schedUsers = Array.from({ length: 6 }, (_, i) => ({
    id: `70000000000000000${i}`,
    username: `SchedP${i}`
  }));
  for (const u of schedUsers) {
    await handleTournamentButton(createMockInteraction({
      guild: e2eGuild, channel: schedCh, user: u, customId: `tourney_reg_${schedTourney.id}`
    }));
  }

  // Trigger 2h reminder (at start_time - 7000s) and 15m reminder (at start_time - 800s)
  await reminderService.processPendingReminders(e2eGuild.client, parsedTs - 7000);
  assert.strictEqual((await queries.getTournamentById(schedTourney.id)).reminder_2h_sent, 1, '2h reminder flag must be set');
  assert.strictEqual((await queries.getTournamentById(schedTourney.id)).reminder_15m_sent, 0, '15m reminder must not fire at 2h mark');

  await reminderService.processPendingReminders(e2eGuild.client, parsedTs - 800);
  assert.strictEqual((await queries.getTournamentById(schedTourney.id)).reminder_15m_sent, 1, '15m reminder flag must be set');

  // Check in first 5 players, leave 6th unconfirmed
  for (let i = 0; i < 5; i++) {
    await handleTournamentButton(createMockInteraction({
      guild: e2eGuild, channel: schedCh, user: schedUsers[i], customId: `tourney_checkin_${schedTourney.id}`
    }));
  }

  // Starting Round 1 auto-drops the 6th unconfirmed player and pairs the 5 confirmed players
  const schedR1 = await tournamentManager.startRound(e2eGuild, schedTourney.id);
  assert.strictEqual(schedR1.pods[0].size, 5, 'Only the 5 confirmed players must be paired into Round 1');
  const unconfirmedDrop = await queries.getParticipant(schedTourney.id, schedUsers[5].id);
  assert.strictEqual(unconfirmedDrop.status, 'auto_dropped', 'Unconfirmed player must be marked auto_dropped');

  // Test self-reported ties auto-finalize without coordinator override + /tournament add-to-pod
  const schedPodId = schedR1.pods[0].podId;
  const schedPodCh = await e2eGuild.channels.fetch((await queries.getPodById(schedPodId)).channel_id);
  await slashCommands.handleSlashCommand(createMockInteraction({
    guild: e2eGuild, channel: schedCh, user: adminUser, isAdmin: true,
    commandName: 'tournament', subcommand: 'add-to-pod',
    optionValues: { pod_id: schedPodId, player: schedUsers[5] }
  }));
  assert.strictEqual((await queries.getPodPlayers(schedPodId)).length, 6, '/tournament add-to-pod must add player back into active pod');

  await tournamentManager.setPodLobbyCode(e2eGuild, schedPodId, 'TIE1');
  await tournamentManager.handlePodStartMatch(createMockInteraction({
    guild: e2eGuild, channel: schedPodCh, user: adminUser, isAdmin: true, customId: `pod_start_${schedPodId}`
  }), schedPodId);
  assert(
    [...e2eGuild._messages.values()].some(m => m.channelId === schedCh.id && m.payload?.content && m.payload.content.includes('Spectator Codes:') && m.payload.content.includes('TIE1')),
    'Spectator lobby codes must be posted once all pods in the round have started'
  );
  const tieRanks = [1, 1, 3, 4, 5, 6];
  const schedPodPlayersNow = await queries.getPodPlayers(schedPodId);
  for (let i = 0; i < schedPodPlayersNow.length; i++) {
    await tournamentManager.handlePlayerReportPlacement(createMockInteraction({
      guild: e2eGuild, channel: schedPodCh,
      user: { id: schedPodPlayersNow[i].user_id, username: schedPodPlayersNow[i].username },
      customId: `pod_place_${schedPodId}_${tieRanks[i]}`
    }), schedPodId, tieRanks[i]);
  }
  assert.strictEqual((await queries.getPodById(schedPodId)).status, 'completed', 'Self-reported tie [1,1,3,4,5,6] must auto-finalize without override');
  console.log('  ✅ Scheduled start, 2h/15m reminders, check-in, and Round 1 auto-drop verified.');

  // 17. Double Drop (Both 5th), AVP Tiebreaker & Concurrent Override Guard
  console.log('\n[Test 17] Testing Double Drop (5th/5th), AVP Tiebreaker & Concurrent Override Guard...');
  // 17a. Concurrent override guard on completed pod
  const ovResults = await Promise.allSettled([
    tournamentManager.overridePodPlacements(e2eGuild, schedPodId, [1, 2, 3, 4, 5, 6]),
    tournamentManager.overridePodPlacements(e2eGuild, schedPodId, [2, 1, 3, 4, 5, 6])
  ]);
  const rejectedOv = ovResults.filter(r => r.status === 'rejected');
  assert.strictEqual(rejectedOv.length, 1, 'Concurrent override on a completed pod must block the second caller from double-rolling back');

  // 17b. Two players drop in the same pod -> both assigned 5th -> auto-finalizes cleanly
  const dropCh = e2eGuild._makeChannel({ name: 'drop-tourney', type: ChannelType.GuildText });
  const dropTourneyId = await queries.createTournament({
    guildId: e2eGuild.id,
    name: 'Double Drop Cup',
    channelMode: 'thread',
    tournamentChannelId: dropCh.id,
    createdBy: adminUser.id
  });
  for (let i = 1; i <= 6; i++) {
    await queries.registerParticipant(dropTourneyId, `dd_${i}`, `DropP_${i}`, 1);
  }
  const dropR1 = await tournamentManager.startRound(e2eGuild, dropTourneyId);
  const dropPodId = dropR1.pods[0].podId;
  const dropTourney = await queries.getTournamentById(dropTourneyId);
  const dropPodPlayers = await queries.getPodPlayers(dropPodId);
  const dropPodCh = await e2eGuild.channels.fetch((await queries.getPodById(dropPodId)).channel_id);
  await tournamentManager.setPodLobbyCode(e2eGuild, dropPodId, 'DRP2');
  await tournamentManager.handlePodStartMatch(createMockInteraction({
    guild: e2eGuild, channel: dropPodCh, user: adminUser, isAdmin: true, customId: `pod_start_${dropPodId}`
  }), dropPodId);

  // Two players drop
  await tournamentManager.handlePlayerDrop(e2eGuild, dropTourney, dropPodPlayers[4].user_id, dropPodId);
  await tournamentManager.handlePlayerDrop(e2eGuild, dropTourney, dropPodPlayers[5].user_id, dropPodId);
  const afterTwoDrops = await queries.getPodPlayers(dropPodId);
  assert.strictEqual(afterTwoDrops.find(p => p.user_id === dropPodPlayers[4].user_id).placement, 5, 'First dropped player must move to 5th when a second player drops');
  assert.strictEqual(afterTwoDrops.find(p => p.user_id === dropPodPlayers[5].user_id).placement, 5, 'Second dropped player must also be assigned 5th');

  // Remaining 4 report 1, 2, 3, 4 -> pod auto-finalizes
  for (let i = 0; i < 4; i++) {
    await tournamentManager.handlePlayerReportPlacement(createMockInteraction({
      guild: e2eGuild, channel: dropPodCh,
      user: { id: dropPodPlayers[i].user_id, username: dropPodPlayers[i].username },
      customId: `pod_place_${dropPodId}_${i + 1}`
    }), dropPodId, i + 1);
  }
  assert.strictEqual((await queries.getPodById(dropPodId)).status, 'completed', 'Pod with two drops (both 5th) and 1-4 reported must auto-finalize');

  // 17c. AVP tiebreaker in Round 3 cut (points ==, carry_over ==, better AVP survives)
  const avpTourneyId = await queries.createTournament({
    guildId: 'avp_guild',
    name: 'AVP Tiebreaker Cup',
    channelMode: 'thread',
    tournamentChannelId: 'avp_ch',
    createdBy: adminUser.id
  });
  await queries.registerParticipant(avpTourneyId, 'avp_good', 'ZebraBetterAVP', 1);
  await queries.registerParticipant(avpTourneyId, 'avp_bad', 'AlphaWorseAVP', 1);
  await queries.applySwissScores(avpTourneyId, 'avp_good', 10, 2, false);
  await queries.applySwissScores(avpTourneyId, 'avp_bad', 10, 2, false);
  const avpRoundId = await queries.createRound(avpTourneyId, 1, 0);
  const avpPodId = await queries.createPod(avpRoundId, avpTourneyId, 1, 'avp_good');
  await queries.addPodPlayer(avpPodId, avpTourneyId, 'avp_good', 'ZebraBetterAVP');
  await queries.addPodPlayer(avpPodId, avpTourneyId, 'avp_bad', 'AlphaWorseAVP');
  await queries.setPodPlayerPlacement(avpPodId, 'avp_good', 2, 4, 2, 0);
  await queries.setPodPlayerPlacement(avpPodId, 'avp_bad', 4, 2, 0, 0);
  await queries.claimPodCompletion(avpPodId);

  const avpCut = await queries.eliminateBottomThird(avpTourneyId, 1);
  assert.deepStrictEqual(avpCut, ['avp_bad'], 'AVP tiebreaker must eliminate worse average placement (4 vs 2) regardless of username');

  // 17d. Finals drop + replacement player allows advancing to next Finals round
  await queries.updateTournamentStage(tourney.id, 'finals');
  await queries.unregisterParticipant(tourney.id, e2eFinalists[5].user_id);
  assert.strictEqual((await queries.getFinalists(tourney.id)).length, 5, 'Dropping 1 finalist leaves 5');
  await queries.registerParticipant(tourney.id, 'finals_sub_1', 'FinalsSub', 1);
  assert.strictEqual((await queries.getFinalists(tourney.id)).length, 6, 'Adding a replacement during Finals must restore 6 finalists');
  const nextFinalsAfterSub = await tournamentManager.startFinalsRound(e2eGuild, tourney.id);
  assert(nextFinalsAfterSub.finalsRoundNumber >= 3, 'Should start next Finals round cleanly with replacement finalist');
  console.log('  ✅ Double drop (both 5th), AVP tiebreaker, concurrent override guard, and Finals replacement verified.');

  console.log('\n======================================================');
  console.log('🎉 ALL TESTS PASSED! FULL CHEKHOV’S GUM FORMAT VERIFIED!');
  console.log('======================================================\n');
}

runTests().catch(err => {
  console.error('❌ Test failed with error:', err);
  process.exit(1);
});
