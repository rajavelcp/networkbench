// The command words of IOS-XE and NX-OS that the config sanitizer leaves in place. Any other word in a
// configuration is taken for something its owner chose, and is replaced: so a password in a command
// the tool has never seen is hidden, not passed on. A missing word costs the visitor one press of
// "Keep"; a word that should not be here can let a name through, so add only words Cisco's own
// commands are made of, never one that is only an example value.
//
// The IOS-XE words are the node and value names of Cisco's published YANG models (Cisco-IOS-XE-native
// and those beside it, 16.9), without those that are not typed at a command line. The NX-OS words and
// the rest were added by hand. Capitals count: a name written in capitals is not a command word.
const WORDS = `
	0x9100 0x9200 1000baset 10gbase-lr 1xrtt 2c 30a 3des 4-byte-as AES_128_CMAC AES_256_CMAC GPB Gbps Kbps Mbps RO RW gRPC a1 a2 a3 a3des a3des-cbc a4
	aaa aaa-available aaa-server ciphers hmac-sha2-256 hmac-sha2-512 host-dependent password-encrypt read-write refuse smart strength-check
	aaa-timeout aaa-user aal5autoppp aal5ciscoppp aal5mux aal5nlpid aal5snap abort-character absolute absolute-timeout absolute-timer abused-drugs
	acccess-list accept accept-both accept-domain accept-lifetime accept-map-request-mapping accept-mappping accept-more-specifics accept-register
	accept-tokens access access-class access-control access-group access-list access-list-seq-rule access-log access-map access-request access-restrict
	access-session accesslist accesslist-ifname accesslist-prefix-gateway accesslist-prefix-gateway-ifname account account-on-resolution accounting
	accounting-list acct-port acct-stop ace ace-rule acg-reload-delay ack ack-delay ack-split acknowledgement acl acllog aclname acr acr-int
	across-interfaces action action-list action-number action-type actions activate activated activated-service-template activation-character active
	active-probe active-sa active-session-modules active-time actively activitycheck adaptive add add-ext add-item add-route addition additional-paths
	additive addon addr addr4-container addr6-container address address-count address-family address-line address-none address-pool address-resolution
	address-table address0 address1 address2 address3 address4 address5 address6 address7 addressed-key addresses addrgroup adjacency adjacency-check
	adjacency-filter adjacency-server adjust-mss adjust-time adjustment-threshold adm-distance admin-down administrative-weight
	administratively-prohibited admission adsl1 adsl2 adsl2plus adult-and-pornography adv-path advanced advancedmetroipaccess advantage-factor
	adventerprise advertise advertise-best-external advertise-gw-ip advertise-l3vpn advertise-labels advertise-local advertise-mac advertise-map
	advertise-pip advertise-set advertise-system-mac advertised-by advertisement advertisement-interval advipservicesk9 advucsuitek9 aes aes-128
	aes-128-cmac aes-192 aes-256 aes-256-cmac aes-cbc aes-cbc-128 aes-cbc-192 aes-cbc-256 aes-gcm-128 aes-gcm-256 aes128-ctr aes192-ctr aes256-ctr
	af-interface af-ip-list af-ip-vrf-list af11 af12 af13 af21 af22 af23 af31 af32 af33 af41 af42 af43 affinity affinity-group affinity-mask afi-group
	after after-encryption after-frr age age-time age-timer agent agent-found agent-id agent-not-found ageout ageout-time aggregate aggregate-address
	aggregate-timer aggregation-type aggressive aggressive-aging aggressive-mode aging aging-time agree agreement ah-hmac ah-md5-hmac ah-sha-hmac
	ah-sha256-hmac ah-sha384-hmac ah-sha512-hmac ahp aigp aigp-metric aigp-rib-metric ais alarm alarm-contact alarm-frequency alarms alcohol-and-tobacco
	alert alerts algo128 algorithm alias aliasing alignment alive all all-active all-afs all-changes all-conf all-interfaces all-modules all-vrfs allocate
	allocate-index allocate-label allocation allow allow-default allow-evpn allow-invalid allow-policy allow-self-ping allow-static-host
	allow-subinterface allow-svi allow-time allow-untrusted allowas-in allowed allowed-locator alt alt-subject-name alt-subjectname alt-vrf
	alternate-address alternate-as always always-compare-med ami analysis-module analytics and annex announce announcement anonymous-reporting-only ansi
	answer-timeout
	any any-any any-local-broadcast any-mac any-options anycast anycast-gateway anycast-gateway-mac anycast-rp anyconnect anyconnect-eap ap ap-mac app
	app-def append applet appletalk application application-attached-device application-attributes application-client-server-stats application-experience
	application-group application-hosting-infra-enable-statue application-inspect application-mac-address application-network-resource
	application-performance application-resource-profile application-response-time application-set application-statistics application-stats
	application-table application-traffic-stats application-updates applications appname appnav appnav-compress appnav-controller appnav-controller-group
	appnav-policy appnav-uncompress apps appx appxk9 apr april aps aqm-register-fnf archive archive-log are-u-there area area-cost area-password area-tag
	area-tag-route-map-container area-tunnel arlog-supress arp arp-entry arp-ether arp-inspection arp-nd arp-ping arpa arpacl arrival as as-confed-set
	as-container as-list as-number as-override as-path as-set as-tos as4-octet ascending ascii ascii-text asdot asn asn-ip asn-nn asnotation asplain
	associate-vrf association assurance asymmetric-only async at at-option at-sign atimer atm atm-acr atm-cdvt atm-clp atom attach attach-policy
	attach-profile attached-host attempts attr-type attri31 attri31-list attribute attribute-flags attribute-map attribute-set attribute-to-service
	attributes au-3 au-4 au-4-atm audio audio-video audit-trail aug august auth auth-fail-vlan auth-framework auth-key auth-port auth-proxy auth-type
	authbypass authc-fail authen-before-forward authenticate authenticate-fail authenticated authentication authentication-failure authentication-key
	authentication-keys authentication-restart authentication-retries authentication-success authenticator authoritative authorization
	authorization-failure authorization-list authorization-status authorization-success authorize authorized authorizing-method-priority authpass
	authz-fail authz-file-error authz-sgacl-fail auto auto-6rd auto-assign auto-bw auto-cost auto-create auto-discard auto-discover-rlocs auto-discovery
	auto-enroll auto-learn auto-recovery auto-repair auto-route-target auto-route-target-cont auto-select auto-sim auto-source auto-summary auto-sync
	auto-tag auto-tunnel auto-update auto-upgrade autocommand autocommand-options autoconfig autocopy-bootflash autodiscovery automate-tester automatic
	automatic-tag autonomous-system autoroute autoroute-exclude autorp autoselect autostate autostop aux avb avc average average-threshold
	average-time-frame avoidance away away-eids ax b-6xonegig b8zs backbone backbonefast backdoor backoff backoff-retry backup backup-bw backup-gateway
	backup-path backup-prot-preempt bad balanced bandwidth bandwidth-hold bandwidth-metric bandwidth-percent bandwidth-resolution bandwith banner base
	base-mac basic basic-threat batch batch-size bay bba-group bc bc-model bc-ms bc0 bc1 bdi bdomain be be-ms before-encryption begin-time best
	best-effort best-external best-range bestpath beyond-scope bfd bfd-debug-trace bfd-nm bfd-reverse-path bfd-template bgp bgp-community bgp-conf bgp-id
	bgp-nexthop bgp-nexthop-tos bgp-vpnv4 bgp-vpnv6 bidir bidir-rp-limit bidirectional bind-acknowledgement bind-error bind-ip-address bind-refresh
	bind-update binding binding-conflict binding-err binding-expn-fail binding-label binding-sid bipv6 bit-count bit-rate bits bits-per-interval-excess
	bits-per-interval-sustained bitswap blackhole blacklist block block-page-interface block-threshold block-time blocked blocksize bloggerd bmp
	bmp-activate bmp-activate-server boff boff-rng boff-t boff-t0 boff0 bonding boolean boot boot-end-marker boot-interface boot-module boot-only
	boot-order boot-start-marker boot-up-fail bootfile bootfile-url bootflash bootp bootp-broadcast bootp-gateway bootpc bootps boottime bootup bootvar
	border border-gateway bot-nets both bounce-port boundary bp-as-num bpdu bpdufilter bpduguard bps br branch brd-id breakout bridge bridge-domain
	broadcast broadcast-interface-disjoint broadcast-option broadcast-underlay broadcastdelay browser-proxy brute-force bsr bstep bstun bucket1 bucket2
	bucket3 bucket4 bucket5 bucket6 bucket7 buckets buckets-kept buffer buffer-size buffered bufferpeak buffersize bufferstat build building builtin bulk
	bulk-data bulkstat bundle-mismatch bundle-stats bundle-status burst burst-normal burst-size-excess burst-size-sustained burst-threshold bus-mode
	business-and-economy business-relevance bvrf bvrf0 bw bw-protect bypass bypass-policy byte byte-length byte-loss-threshold bytes bytes-count c-11 c-12
	c-2 c-3 c-4 c-mac c-port c2900 c3900 c3pl-class-table c3pl-policy-table c6kxbar c9300-24p c9300-24t c9300-24u c9300-48p c9300-48t c9300-48u ca
	cable-length cablelength cac-policer cache cache-file-error cache-limit cache-rejected-sa cache-sa-state cache-size cache-timeout cached
	calendar-valid call call-home call-information callback callhome callin calling-station-id callout cancel candidate capabilities capabilities-manager
	capability capability-negotiated captive-bypass-portal captive-portal captive-portal-bypass capwap card card-status carrier-delay cat9k catch-all
	categories categories-reputation category cause cbac cbgp2 cbqos cbr cbwfq cc cc-range ccme cdns cdp cdp-vtp ce ce-vlan cef cellular cem cem-acr
	cem-group cem-group-atm cem-group-timeslots cem-group-unframed cemoudp central-policy-push cert cert-request certificate certificate-cache certtype
	ces cfm cfs cgmp chain challenge challenge-length chan-not-avail change changed-config changes channel channel-group channel-group-timeslots
	channel-misconfig channel-protocol channel-unreachable-timer chap char character chargen chassis check check-control-plane-failure
	check-ctrl-plane-failure check-presence check-reply checkpoint checksum chunk cifs cimc cipher cir circuit circuit-id circuit-type
	cisco-integrated-client-firewall cisco-nas-port cisco-phone cisco-security-agent cisco-softphone cisco-specific civic-location civic-location-id ckm
	class class-and class-default class-map class-name class-number class-replace class-type classification classifier classify classify-by-domain
	classless clean cleanup clear clear-key clear-password clear-session cli client client-endpoint client-id client-identifier client-ip client-ip-mask
	client-ip-mask-vrf client-ip-vrf client-mac client-to-client client-to-serve client-to-server clis clns clns-es clns-is clock clock-period clock-rate
	close closed clus-num cluster cluster-id cluster-list cmac-aes-128 cmd cmns cn cnpd cns-events co coap coarse-grain code codec codec-interval
	codec-numpackets codec-size cold-boot coldstart collect collect-bw collection collection-interval collector colon com-security combined comm-list
	comm-list-expanded comm-list-standard command command-list commands comment common common-acl common-criteria-policy common-name commonname-conf
	community community-id community-list community-map community-map-list community-or-user community-well-known comp-lzs compare-neighborid
	compare-routerid compatible complete composite compress-config compression computer-and-internet-info computer-and-internet-security con condition
	conf conf-arg confed confederation confidentiality-offset config config-commands config-commands-only config-copy config-ctid config-exchange
	config-fabric-auto config-fabric-iwan config-fabric-iwan-virtual-network config-fabric-iwan-virtual-network-prefix-group config-key config-maintenance
	config-maintenance-templ config-pm-agent config-pm-agent-instance config-register config-service-chain-path-mode config-service-chain-sf-mode
	config-sync configsync configuration configuration-conf configure configured confirm-burst-byte confirm-commit confirmed-spam-sources conflict conform
	conform-action conform-drop conform-set-clp-transmit conform-set-cos-transmit conform-set-cos-transmit-table conform-set-discard-class-transmit
	conform-set-dscp-transmit conform-set-dscp-transmit-table conform-set-frde-transmit conform-set-mpls-exp-imposition-transmit
	conform-set-mpls-exp-imposition-transmit-table conform-set-mpls-exp-topmost-transmit conform-set-mpls-exp-topmost-transmit-table
	conform-set-prec-transmit conform-set-prec-transmit-table conform-set-qos-transmit conform-set-qos-transmit-table conform-transmit confreg
	conn-config-err conn-down conn-srcaddr-err conn-up connect connect-source connected connected-prefix-sid-map connected-route connection
	connection-mode connection-status connectivity consent consistency-check consistency-checker console console-conf consumption contact content
	contenttype context continue continue-drop continuity-check control control-direction control-group control-mode control-packet control-packet-learn
	control-packets control-plane control-plane-host control-policy control-vlan controller controller-tx-ex-list controls converge convergence-speed
	conversation-traffic-stats conversion-error cookie cookie-challenge copp copp-class copp-system-p-policy-dense copp-system-p-policy-lenient
	copp-system-p-policy-moderate copp-system-p-policy-strict copy copy-attributes copy-config cos cos-based cos-container cos-map cos-values cos2 cost
	cost-community cost-limit cot coti count countdown counter counters country-conf cpu cpu-range cpu-threshold cpu-units crashinfo crc-thresh crc4
	create credential credential-download credentials crit critical critical-authentication critical-authentication-conf critical-event crl cron
	cron-entry cross-connect crosscheck crypto crypto-local crypto-map crypto-offload cryptographic-algorithm cryptomap cs1 cs2 cs3 cs4 cs5 cs6 cs7 csd
	csnp-interval csnp-interval-list csr1000v csrp ctcp cts cts-alarm cult-and-occult current current-method-priority custom custom-page customer-edge
	customer-info cwr cws-tunnel cxsc d3p daemon daily dampen dampen-igp dampen-igp-metric dampening dampening-list dampening-time data
	data-character-bits data-checking data-group data-pattern data-profile data-profile-list database database-filter database-mapping
	database-mapping-option databits datak9 datalink dataplane-default date date-end-day date-end-month date-end-time date-end-year date1 date2 date3
	date4 datetime dating day day-of-month days daytime dbl dc dce-mode dci-advertise-pip dci-tracking dclass ddt deactivation dead dead-criteria
	dead-interval dead-sites deadtime deauthenticate debounce-count debug debugging dec decapsulate-any decapsulation december decimal decnet decnet-node
	decoupled decrement decrypt default default-class default-cost default-exclusion default-gateway default-information default-information-originate
	default-interface default-metric default-miss default-network default-originate default-peer default-policy default-route default-router default-rtp
	default-set
	default-state default-tcp defaultpolicy define definition del-pol delay delay-metric delay-one-in delay-req delay-restore delay-start delay-time
	delayed-deletion-interval delegate delete delimiter demand-circuit demux denominator dense-mode deny deny-pack deployment des des-cbc des-ede3-cbc
	des56 descending description desirable desired dest dest-ip dest-ipv4 dest-mask dest-only dest-option dest-pfx dest-port destination
	destination-address destination-any destination-group destination-guard destination-host destination-pattern destination-port destination-ports
	destination-prefix
	destination-prefix-tos destination-profile destination-unreachable destination-vrf destination-wildcard-bits detach detail detailed details detect
	detection deterministic deterministic-med dev-ops device device-role device-sensor device-tracking df df-bit df-election dfbit dh-group dhaad-reply
	dhaad-request dhcp dhcp-pool dhcp-rate-limit dhcp-snooping dhcp4 dhcp6 dhe-psk-aes128-cbc-sha1 dhe-psk-aes256-cbc-sha1 dhgroup di-rt diagnose
	diagnostic diagnostics dial dialer dialer-group dialer-list dialin diameter diffservmib digits dir direct direct-broadcast directed-broadcast
	directed-request direction director directory disable disable-connected-check disable-eadi disable-fallback disable-headend-vc disable-ip-fast-frag
	disable-kernel-core disable-offload disable-peer-as-check disable-port disable-timer disable-ttl-propagate disabled disallow disassociate discard
	discard-class discard-class-based discard-route disconnect disconnect-revoked-peers discover discovery discrete discriminator disjoint-path
	disk-size-mb display distance distance-list distribute distribute-list distributed distributions-of-statistics-kept diverse-path divert dlsw dm-log
	dm-rdr dm-rdr-pct dm-rdr0 dmi dmval dmvpn dmzlink-bw dn dna-advantage dna-essentials dnis dns dns-server dns-timeout dnscrypt dnsix do do-all
	do-not-apply do-not-transmit do-until-failure do-until-success dod-host-prohibited dod-net-prohibited doi domain domain-id domain-list domain-lookup
	domain-lookup-conf domain-match domain-name domain-password domain-profile domain-tag dont-allow dot dot11-port dot11-qos dot1ad dot1as dot1p dot1q
	dot1q-in-clear dot1q-tunnel dot1x dot1x-list dot1x-server-timeout dot1x-supp-timeout dotted-decimal double-wide down down-when-looped download
	downstream dp dp-ipv6-prefix dpd dpd-container dpd-query dport dps dr-priority drip drop drop-fragments drop-inactive drop-on-fail drop-one-in
	drop-threshold drop-unsecure dropped dropped-packets drops ds-te ds0-busyout ds1 ds1-loopback ds3 dscp dscp-based dscp-to-cos dsl-sync-rate dsp dspu
	dst dst-any dst-eq dst-gt dst-host dst-ip dst-ipv6-prefix dst-lt dst-mac dst-mixed-ip-port dst-neq dst-next-hop dst-object-group dst-port dst-vrf dtls
	dtp dtp-flap dtr-active dtr-delay dual-active dual-active-detection dual-as dual-homed dual-stage dummy duplex duplicates duplication duration dvi4
	dvi4-2 dvi4-3 dvi4-4 dvmrp dvrf dvrf0 dying-gasp dyinggasp dyn-eid dyn-fqdn dyn-mc-pri dyn-pri dynamic dynamic-author dynamic-content dynamic-eid
	dynamic-expiry-timeout dynamic-map dynamic-med-interval dynamic-queues e-racl e-thresh e1 e2etransparent e3 eap eap-user eapol ebgp ebgp-multihop ec
	ecdsa ecdsa-sha2-nistp256 ecdsa-sha2-nistp384 ecdsa-sha2-nistp521 ecdsa-sig ece echo echo-interface echo-reply echo-request ecio ecn edge
	educational-institutions ef effective effective-bandwidth-metric effective-bandwith-metric efp egp egr-racl egress egress-records eibgp eid-cont
	eid-interface eid-notify eid-prefix eid-record eid-table eig-filt eigrp eigrp-as eigrp-or-ospf-id elapsed else elseif email email-conf
	embedded-service-engine emerg emergencies emergency empty empty-rt en-3des enable enable-break enable-choice enable-ilmi-trap enable-level
	enable-offload enable2 enabled encap encapsulate encapsulation encapsulation-format encode encoding encrypt encrypt-key encrypted encrypted-text
	encryption encryption-aes encryption-key enctype end end-class-map end-key end-policy-map end-reason endif endpoint energywise enforce
	enforce-first-as enforcePriv enforcement enforcement-only enforcepriv engine engineID engineid enhanced enhanced-error enroll enrollment
	enterprise-oid enterprise-prefix entertainment-and-arts entity-diag entity-qfp entity-state entries entropy entropy-label entry entservices
	enumeration-in-out env environment envmon eool eou ephemeral-max epld epm epoch-1900 epoch-1970 eq equivalent-path-round-robin err err-thresh
	errdisable error error-disable-interface error-message error-xcon errors erspan-destination erspan-source escape-character esm esmc esp esp-3des
	esp-aes esp-des esp-gcm esp-gmac esp-hmac esp-md5-hmac esp-null esp-seal esp-sha-hmac esp-sha256-hmac esp-sha384-hmac esp-sha512-hmac established
	estimate et-analytics eth ether-oam etherchannel ethernet ethernet-cfm ethernet-container ethernet-segment ethertype ethpm etr etr-enable
	etr-interface-ip etype eval-only evc evc-xconnect even event event-log event-manager event-occured event-publisher event-trace eventmanager events
	every evpn evpn-cont evpn-instance exact exact-match exceed exceed-action exceed-drop exceed-dscp exceed-set-clp-transmit exceed-set-cos-transmit
	exceed-set-discard-class-transmit exceed-set-dscp-transmit exceed-set-dscp-transmit-table exceed-set-frde-transmit
	exceed-set-mpls-exp-imposition-transmit exceed-set-mpls-exp-topmost-transmit exceed-set-prec-transmit exceed-set-qos-transmit exceed-transmit except
	exception excess-burst-byte exclude exclude-default exclude-srlg excluded excluded-address excomm-list-name exec exec-banner exec-callback
	exec-character-bits exec-submode exec-timeout exec-wait execute exempt exist-map exit exit-address-family exit-af-interface exit-af-topology
	exit-bmp-server-mode exit-peer-policy exit-peer-session exit-service-family exit-sf-interface exit-vrf exp exp-bundle expanded expanded-acl
	expanded-grouping expected expense experimental expire expired expires-on expiry expiry-time explicit explicit-null explicit-path explicit-tracking
	exponential exponential-weighting-constant export export-asn export-protocol exportable exporter exporter-stats expose ext-ip ext-range ext-security
	extcomm-list extcommunity extcommunity-list extend extendable extended extended-delay extended-grouping extended-host extended-subnet-mode extends
	extension extern-as external external-alarm external-interlevel-container external-lsa external-metrics external-route external-routes
	external-rtfilter external2 ezvpn f-thresh fabric fabric-domain fabric-group fabric-tracking fabricpath facility facility-alarm fail fail-close
	fail-interval fail-open failover failovertimer failsafe failure failure-retry-delay failures fair-queue fair-queue-conf fall-over fallback
	fallback-dst-mac fallback-list fallback2 fallback3 falling falling-event falling-threshold fan fan-fail-action fashion-and-beauty fast
	fast-external-fallover fast-flood fast-hello fast-local-repair fast-reroute fast-switchover fastethernet fasttrack fatal fatal-count fault-oam fax fc
	fc-nvme fc-scsi fcoe fcs fcsp feature feature-set feb february fecn-adapt fex fhrp fib-accelerate field fifteen file file-transfer filename
	filename-list filepath filesize filesys filter filter-fhrp filter-list filter-sa-request filtered fin fin-wait financial-services fine-grain
	fingerprint finrst-timeout finwait-time fips-mode firewall firmware first five fivegigabitethernet fixed fixup flag flags flap-setting flapping-delay
	flash flash-1-path flash-list flash-override flash-path flash-update-threshold flex-links flexvpn flexvpn-bypass-tcam flood flood-reduction flooding
	flooding-suppression floor flow flow-export flow-label flow-modify flow-monitor flow-sampler flow-tuple flowcontrol flowmib flowmon flows flowset
	flowspec flush fnf follow for for-login forbidden force force-authorized force-multicast force-unauthorized forced foreach forever format format-type
	fortygigabitethernet forward forward-protocol forward-time forwarded forwarder forwarding forwarding-address forwarding-adjacency forwarding-holding
	forwarding-status forwarding-threshold fota foundationsuitek9 four four-pair fourteen fpd fqdn fr-de fr-dlci fr-voice-adapt fragment fragmentation
	fragments frame frame-period frame-relay frame-seconds framing framing-unframed frequency fri friday from from-encapsulation from-xot fru-ctrl fsu ftp
	ftp-data full full-duplex full-flow full-help full-reverse fully-specify fvrf fw-drop fwd fwd-list g711alaw g711ulaw g722 g723 g728 g729 g729a
	garbage-collection gatekeeper gateway gateway-ip gateway-key gateway-prefix-in gauge gbic-invalid gbps gcm-aes-128 gcm-aes-256 gcm-aes-xpn-128
	gcm-aes-xpn-256 gcm-encrypt gdoi ge gen-key general-keys general-parameter-problem general-purpose generate generator generic-trapnum get giaddr
	gigabitethernet gigabitethernet0 gikev2 gir gkm glbp glean global global-autoconf global-block global-ip global-pool global-port global-suppress-arp
	global-unique gls gmt goto gpb gps graceful-restart graceful-shutdown grant granularity gratuitous gratuitous-arps gratuitous-arps-conf gre gross
	group group-based group-best group-key group-list group-listen group-lock group-name group-object group-range group-tag group-word group1 group14
	group15 group16 group19 group2 group20 group21 group24 group5 grouped groups grpc gshut gsm gt gtc gtp gtpv0 gtpv1 guarantee-first guaranteed guard
	guest guest-vlan gw-list h261 h263 h323 ha-mode half half-close half-duplex half-life-penalty half-life-time half-open half-open-sessions handler
	hardware hardware-address hardware-loadsharing hash hash-function hash-generation hash-polynomial hate-and-racism hbh hdb3 hdlc-pass-through head
	head-end header header-length health-and-medicine heartbeat heavy held-period hello hello-interval hello-interval-list hello-multiplier
	hello-multiplier-list hello-time help help-neighbor helper helper-address hex hex-data hex-line hex-list hexadecimal hh-mm hh-mm-ss hidden hide
	hide-telnet-addresses hierarchy high high-limit high-percent high-risk high-rotary high-threshold highest hipriority histogram history history-size
	hm-test-recover hm-thresh-reached hmac-md5 hmac-sha-1 hmac-sha-1-12 hmac-sha-1-20 hmac-sha-256 hmac-sha-384 hmac-sha-512 hold-count hold-priority
	hold-queue hold-time holddown holdtime holdup-time home hop-by-hop hop-limit hops hops-of-statistics-kept host host-association host-container
	host-interface host-ip host-isolated host-list host-mode host-name host-precedence-unreachable host-reachability host-redirect host-routes
	host-routing host-tos-redirect host-tos-unreachable host-unknown host-unreachable hostname hosts hoti hour hour-min hour-min-sec hours
	hours-of-statistics-kept how hs-redundancy hsdpa hspa hspa-plus hspw-icrm-grp hsrp hsrpv2 hsupa http http-method http-ports http-proxy http-server
	http-services http-url https hub hub-ip hundredgige hunting-and-fishing hw-module hw-switch hyphen hysteresis iam ibgp iburst ica icam icmp icmp-echo
	icmp-errors icmp-timeout icmp-unreachable-allow icmpv6 icsudsu id id-mac id-send id-type id1 id2 ident identifier identity identity-update idle
	idle-time idle-time-container idle-timeout idx ieee ietf if if-authenticated if-needed if-state if-state-change ifalias ifindex ifmib igmp ignore
	ignore-attached-bit ignore-bulk ignore-case ignore-count ignore-lsp-errors ignore-open-session ignore-preferred-server ignore-time igp igp-cost
	igp-metric igrp ike ikev2 ikev2-profile ilmi-keepalive ils im ima ima-group image-and-video-search imap immediate immediate-leave implementor
	implicit-null implicit-withdraw import import-asn importance imposition in in-band in-negotiation-sa in-out inactive inactive-timeout inactivity
	inactivity-timeout inactivity-timer inbound inc-exl include include-connected include-exclusive include-in-access-req include-local-lan include-ports
	include-stub included includes inclusive incoming incomplete inconsistency increment independent index indirection individual-stock-advice-and-tools
	infinite infinity info inform information information-reply information-request informational informs ing-ifacl ing-racl ingress ingress-encap
	ingress-replication inherit init init-state initial initial-contact initial-delay initial-refresh initial-retransmit-delay initial-wait initialization
	initiate initiator inject-map injection inline inline-power inner inner-packet-inspection inout inplace-modify input input-drop input-interface
	input-output input-queue input-source inputs insert insert-before insertion inside inside-global inside-pfx inside-prefixes inspect inspect-drop
	inspect-global inspect-global-deprecate inspect-police inspect-vrf inspect-zone inspection install install-routes-recurse-via-nexthop installation
	instance instance-container instance-id instance-id-eid-prefix-list instance-id-list instance-list instance-range insufficient-power int
	intbus-crcexcd intbus-crcrcvrd intdata1 intdata2 integrity inter-area inter-area-summary inter-vrf interactive intercept-https-enable interchassis
	interest interface interface-config interface-default interface-id interface-list interface-next-hop interface-old interface-port-number interface-qos
	interface-table interface-template interface-vlan interface-with-vrf interlevel internal internal-as internal-license internal-route internal-vlan
	international internet internet-bound internet-communications internet-portals interop-version interoperable interrupt interrupt-interval
	interrupt-max interrupt-time interval interval-timeout intervals intervals-level-1 intervals-level-2 intervals-levels interworking into intra-area
	invalid invalid-input-current invalid-output-current invalid-pim-message invalid-spi-recovery invalidation inventory io iomd iomem ios-xe iosxe iox ip
	ip-access-list ip-addr-max ip-addr-min ip-address ip-address-mask ip-camera ip-format ip-format-secondary ip-in ip-list ip-object ip-out ip-ports
	ip-precedence ip-protocol ip-route-interface-forwarding-list ip-tunnel ip-vrf ipaddress ipaddress-conf ipaddress-or-host ipbase ipbasek9 ipcp ipdest
	ipfix ipinip ipip iplocalpool ipmobile ipmulticast ipprefix ipsec ipsec-3des ipsec-isakmp ipsec-manual ipsec-policy ipsec-profile ipservices
	ipservicesk9 ipsla ipv4 ipv4-addr ipv4-addr-slash-prefix-len ipv4-addrees ipv4-address ipv4-address-mcast ipv4-deny ipv4-des ipv4-end ipv4-flowspec
	ipv4-host ipv4-host-list ipv4-host-transport-list ipv4-host-vrf-list ipv4-host-vrf-transport-list ipv4-interface ipv4-ipv6 ipv4-mask ipv4-mdt
	ipv4-multicast ipv4-mvpn ipv4-or-hostname ipv4-prefix ipv4-range ipv4-source ipv4-start ipv4-strict-spf ipv4-subnet-type1 ipv4-subnet-type2
	ipv4-to-mpls ipv4-unicast ipv40 ipv6 ipv6-addr ipv6-addrees ipv6-address ipv6-address-mcast ipv6-flowspec ipv6-fwd-list ipv6-host ipv6-host-list
	ipv6-host-transport-list ipv6-host-vrf-list ipv6-host-vrf-transport-list ipv6-interface ipv6-label ipv6-link-local ipv6-multicast ipv6-mvpn
	ipv6-nexthop ipv6-object ipv6-prefix ipv6-range ipv6-route-list ipv6-to-mpls ipv6-unicast ipv6inip ipv6ip ipv6s ipx irc is-multicast is-tag isakmp
	isakmp-profile isatap isdn isg-mib isis isis-area isis-atag isis-container isis-leak isis-level-routes isis-metric isis-redistribute isis-tag isl
	iso-area-tag iso-atag iso-igrp iso-igrp-area iso-igrp-container isoigrp-list isolated ispf issuer-name itd itr itr-enable itr-rlocs itu ivrf
	iwan-fabric j1 jan january jit-pol jitter job-search join join-group join-interface join-key jpeg jul july jumbo jumbomtu jump jun june kazaa2 kbps
	keep keep-all-paths keepalive keepalive-interval keepalive-settings kern key key-0 key-6 key-7 key-address key-bit key-chain key-chain-list
	key-control key-hash key-host key-index key-label key-octet-string key-pwd key-server key-string key-wrap keychain keying keyloggers-and-monitoring
	keypair-name keyring keys keysize keystore-file-error keystore-sync-fail keyword kickin kickstart kilo-bits kilobits kilobytes klogin kod krb5
	krb5-instance krb5-telnet kshell kstack l16 l16-2 l2 l2-entry-limit l2-port l2cos l2protocol l2protocol-tunnel l2pt-forward-all l2ptguard l2tc l2tp
	l2tpv2 l2tpv3 l2tpv3ietf l2transport l2tun l2tun-pseudowire-status l2tun-session l2vni l2vpn l2vpn-config l2vpn-evpn l2vpn-vpls l3 l3-port l3-proto
	l3qos l3vni l3vpn label labeled-unicast labels lacp lan-fabric lanbase lanbasek9 lapb-ta large large-community last last-as last-as-cont last-failure
	last-member-query-count last-member-query-interval last-resort last-success lat late latency latitude layer-2 layer-3 layer-all layer2 layer3 lb-server lbl
	lc-detect ldap ldp le leader leak-map leap learn learning learnt-interface lease lease-value least-outstanding leave leave-all legacy length lengths
	level level-1 level-1-2 level-2 level-2-only level-change levels lg-name license license-level life lifetime lifetime-group lifetime-local liin-vrf
	limit limit-resource line line-list line-mode line-protocol linecard-disjoint linecode linenumber lines link link-address link-down link-fail-rpt
	link-fault link-flap link-group link-local link-local-address link-management link-metrics link-monitor link-monitor-failure link-recovery link-status
	link-status-capas link-type link-up linkdown links linksec linkup lisp lisp-ip-route-import lisp-list list listen listener lite liveness lives-kept
	llc2 lldp llq lls lmi load load-balance load-balance-hash load-balancing load-interval load-share load-sharing loading loam loc-reach-algorithm local
	local-AS local-address local-as local-auth local-block-server local-case local-domain local-information local-interface local-ip local-label
	local-learning local-port local-pref local-preference local-proxy-arp local-rib-criteria local-routing local-server local-uf local-vpi-vci local0
	local1 local2 local3 local4 local5 local6 local7 localhost locality locality-conf localizedV2key localizedkey localtime location location-group
	location-identifier locator locator-down locator-scope locator-set locator-set-container locator-table lockdown log log-adj-changes
	log-adjacency-changes log-buffer log-changes log-hidden log-input log-message log-neighbor-changes log-reuse log-update logged logging
	logging-interval login login-auth-bypass logout-window-disabled logs long long-drop long-lived longer-prefixes longitude lookup lookup-settings loop
	loop-detection loop-inconsistency loop-timed loopback loopback-frequency loopguard loose lop loss loss-pol lost low low-address-list
	low-high-address-list low-latency-data low-memory low-percent low-risk low-rotary low-watermark lower lower-case lower-limit lowest
	lowest-backup-path-metric lowest-metric lpc lpd lpr ls-redundancy lsa lsa-group lsa-maxage lsa-originate lsb-reports lsp lsp-full lsp-gen-interval
	lsp-interval lsp-mtu lsp-refresh-interval lsp-selection lsp-switchover lsr lsr-path lt lte lte-fdd lte-tdd lu-case m4route-mem m6route-mem mab mac
	mac-address mac-address-mask mac-address-table mac-delimiter mac-filtering mac-learning mac-limit mac-list mac-move mac-notification mac-notification2
	mac-only mac-refresh mac-remote-error-xcon mac-security macro macsec macsec-cipher-suite macsec-option mail main-cpu maintenance maintenance-mode
	maintenance-template major malware-sites mam manage managed-config-flag management management-address management-application-gateway
	management-guest-interface-default-gateway management-guest-ip-netmask management-interface manager mandatory manet manual map map-cache
	map-cache-container map-cache-limit map-cache-persistent map-cache-ttl map-client map-group map-ipv6-gdoi map-notify-group map-only map-register
	map-request map-request-source map-resolver map-server map-server-peer mapi mapping mapping-id mapping-server mar march mark mark-probability
	marker-statistics marking mask mask-reply mask-request master match match-all match-any match-first match-host match-in-vrf match-local-traffic
	match-none match-statistics max max-addresses max-age max-area-addresses max-associations max-backoff max-buffers max-bundle max-bw max-connections
	max-delay max-destination max-entries max-eor-time max-event-timeout max-fail max-fill max-flaps max-flash max-fragments max-hop max-hops
	max-http-conns max-in-negotation-sa max-incomplete max-len max-logins max-lsa max-lsp-lifetime max-map-cache-entries max-met max-metric max-min
	max-neg-sa max-per-entry max-range-utilization max-rate max-reassemblies max-reauth-req max-recovery max-redirects max-reliability max-req
	max-reservable-bw max-reserved-bandwidth max-response-time max-retry max-sa max-send max-session max-sessions max-size max-start max-suppress-penalty
	max-suppress-time max-tcp-port max-threshold max-throughput max-time max-udp-port max-update-rate max-users max-wait maxas-limit maxcommunity-limit
	maxdistance maxextcommunity-limit maxflow maxhops maximum maximum-cost maximum-hops maximum-metric maximum-paths maximum-prefix maximum-segment-size
	maximum-supressing-time maximum-thresh maxpoll maxpr maxrun maxsize maxstartups may mbps mc-peer mc-port mc-pri mc-prior mcast mcast-group mcp mcr
	mcr-conf md5 mdix mdns-sd mdt mdt-config-data mdt-group mdt-receivers mdt-subscription mdt-xfrm mdt-xfrm-attr-none mdt-xfrm-input mdt-xfrm-input-field
	mdt-xfrm-lop-none mdt-xfrm-op mdt-xfrm-op-fields mdt-xfrm-op-filters mean med media media-player media-stop media-type medium mef-num mem-ipv4
	mem-vcid member member-in-one-line member-interface member-removed member-upgrade-notification members memory memory-capacity-mb memory-size
	memory-utilization mep mep-down mep-missing mep-unknown mep-up merge mesh mesh-group message message-authenticator message-counter message-digest
	message-digest-key message-length message-send-fail message-type metadata metadata-version-table method method-est method-list method-timeout metric
	metric-change metric-list metric-style metric-tag-container metric-type metrics metroaccess metroaggrservices metroipaccess metroipservices
	metroservices mgmtvrf mgre mib mib-object mib-trap mibversion microloop microseconds middle migration milli-seconds milliseconds milliseconds-interval
	min min-bundle min-bw min-delay min-fill min-len min-links min-max min-monetary-cost min-rate min-rx min-size min-threshold min-time min-tx min_rx
	mindistance minimal minimum minimum-mask minimum-mask-length minimum-neighbor-hold minimum-thresh minimum-wait minor minpoll minusack minusfin
	minuspsh minusrst minussyn minusurg minute minutes mip mirror misconfig mismatch misses missing-as-worst mitigation-mode mixed-mode mka mlacp
	mlacp-minlink mld mld-query mld-reduction mld-report mldp mls mnemonics mobile mobile-ip mobile-redirect mobility mode mode-button mode-list modem
	modem-state moderate-risk modexp-throttle-window modify-discovered module module-type modulus mon monday monitor monitor-cache-percent monitor-conf
	monitor-load monitor-session monitor-timer monitoring monitoring-interval month month1 month2 month3 month4 monthly mop mos mos-pol mos-thresh mospf
	motd motd-banner motor-vehicles move mp2mp mp2t mpa mpath mpd-advertisement mpd-solicitation mpid mpls mpls-end-of-stack mpls-fast-reroute mpls-label
	mpls-ldp mpls-non-end-of-stack mpls-te-mode-config-lsp-attr mpls-traffic-eng mpls-vpn mpv mroute mroute-cache mrouter mrv ms ms-based ms-chap
	ms-chap-v2 mschapv2 msdp msec msecs msg msg-body msg-code msg-parse-err msg-type-case msisdn msrpc mst mst-instance mtu mtu-ignore mtup mtur mtx-infra
	multi-area multi-auth multi-domain multi-hop multi-host multi-point multi-session multi-site multi-tenancy multi-topology multicast multicast-flows
	multicast-group-max multicast-group-min multicast-intact multicast-routing multihoming multihop-hostname multilink multilsp multipath multipath-relax
	multiplier multipoint multisite multitopology must-not-secure must-secure mvpn mvrp mypubkey n-prior nagle name name-lookup name-mangler
	name-nd-inspection-policy name-server named-acl named-key named-ordering-route-map named-rb-acl names nameseerver4 nameserver nameserver2 narrow
	narrow-wide nas-log nas-port-detail nasi nat nat-static-proto-transport-interface-list nat-static-transport-interface-list nat-static-transport-list
	nat-static-transport-list-with-vrf nat-t nat-transparency nat-traversal-router nat66 native native-forward nbar nbm nbma nbma-ipv4 nbma-mode
	nbr-igp-id nbr-proxy-reply nc nd nd-na nd-ns nd-suppress ndp ne negotiate negotiated negotiation neighbor neighbor-added neighbor-advertisement
	neighbor-change neighbor-changes neighbor-content neighbor-deleted neighbor-down neighbor-group neighbor-liveness neighbor-propagation-delay-threshold
	neighbor-solicitation neighbor-state-change neighbors nemo neq net net-redirect net-tos-redirect net-tos-unreachable net-unreachable netbios
	netbios-dgm netbios-ns netbios-ss netconf netflow netflow-original netflow-sampler netflow-v5 netflow-v9 netinput netmask netmask-format network
	network-admin network-advantage network-clock network-essentials network-id network-link network-operator network-policy network-qos network-unknown
	never new-connections new-format new-master new-member new-model newroot news-and-media next-address next-header next-hop next-hop-based next-hop-self
	next-hop-unchanged next-label next-lop next-method nexthop nexus nfas-status nfs ngmvpn ngoam nh-ipv6 nha-ipv6 nha-ipv60 nhc nhop-only nhp nhrp
	nhrp-name nhs nhs-fqdn nhs-pri nineteen nlri nmea nmea-conf nmr nmr-ttl nni nntp no no-activation-character no-admin no-advertise no-alias
	no-auth-fail-vlan no-autoconfig no-encap no-exec no-export no-ext-capability no-filter no-guest-vlan no-mask no-match no-op no-payload no-pim
	no-prepend no-redistribution no-response no-room-for-option no-route no-routes no-shut no-summary no-suppress-linenumber no-synch-on-start no-trigger
	no-truncate no-unique no-vrf no-xauth noauth node node-discovery node-protect node-protecting nohangup non-authoritative non-bgp non-broadcast
	non-caching non-client-nrt non-critical non-dc non-deterministic non-disruptive non-exist-map non-exportable non-global-vrf non-recursive
	non-recursive-prefix non-revertive non-silent non-site-ttl non-vrf non500-isakmp none nonegotiate nonewline nopassword nopeerup-delay normal nos
	nosplit-tunnel not not-advertise not-found notation notice notification notification-rate notifications notify nov november now nr ns-l3qos ns-qos
	ns-vqos nsap nsapa nsf nsf-switchover nsr nsr-list nssa nssa-external nssa-external-routes nssa-only nssa-trans-change nssa-translation ntp ntp-server
	ntr null null-username num-packets num-samples number number-expanded number-failures number-of-days number-of-entries number-packets number-standard
	number-unreachables numbers nv nv-storage nve nvram nxapi nxos nxsdk oam oam-pvc oam-remote-failure object object-group object-group-search
	object-list observation observation-point observe occur-at occurs oce ocsp oct octet october odd odr oer of-port off offset offset-list ofm oid oir
	ol-acl old old-slip-prompts oldstyle on on-demand on-failure on-for-login-auth on-membership-change on-reload on-route-change on-startup on-success
	onboard onchange one one-byte one-minute one-shot one-time one-way-delay onegig onehop onep onep-plain onep-tls online-greeting-cards
	online-personal-storage only only-explicitly-allowed onset onset-threshold op op-event opaque open open-http-proxies openconfig openflow openstandard
	oper-nodeid-change oper-state operating operator operator-none optimize optimize-bw option option-default option-insert option-list option-missing
	option-range optional options or order ordered ordering-seq orf organization-conf organization-name organization-unit organizationalunit-conf origin
	origin-id original
	original-input original-output originate orphan os3-id ospf ospf-distance ospfv3 other-xtr-probe otv oui out out-of out-of-band out-of-order outbound
	outgoing output output-chain output-delay output-features outside overflow-limit overflow-threshold overhead overlay overlay-address overload override
	owner p2mp p2p p2ptransparent pac pacing pack packet packet-in packet-loss packet-loss-threshold packet-rate packet-service packet-too-big packet-type
	packets packetsize pad pad-conf padding pae page page-profile pagp pagp-flap pair-wise-key pair-wise-keying pak-priority panic pap parameter
	parameter-map parameter-option parameter-problem parameterized parameters parity parked-sites parser partition pass pass-through passive
	passive-interface passive-only passive-open passphrase passthrough-reason password password-container password-encryption password-list
	password-policy password-range password-recovery path path-attribute path-echo path-errors path-jitter path-last-resort path-mtu-discovery path-option
	path-preference path-selection pathcost patherr paths paths-of-statistics-kept pattern pause pay-to-surf payload payload-length pbr pc-speed
	pcanywhere-data pcanywhere-status pcc pce pcma pcmu pcp pcr pdelay-req pdp pdu peak peak-burst peak-burst-ms peak-rate peap peer peer-address
	peer-container peer-default peer-fib-state-change peer-gateway peer-group peer-id-container peer-id-list peer-ip peer-keepalive peer-link peer-policy
	peer-policy-updated peer-reload peer-router peer-session peer-sgt peer-state-change peer-switch peer4-octet peering peers peers-as pem pem-3des
	pending per per-ace per-bd per-box per-ce per-destination per-entry per-evi per-filter per-flow per-host per-interface per-port per-prefix per-vrf
	percent percentage performance performance-monitor period periodic permanent permissions permisssion permit perpetual-poe-ha persist persistent
	personal-sites-and-blogs peruser pfr pfr-map pfr-tc pfr-tg pfs philosophy-and-political-advocacy phishing-and-other-frauds phone physical-layer pid
	pid-list pim pim-auto-rp pim-dvmrp pim-mode pim-sm pim6 pin ping pipeline pir pir-be pir-be-ms pk-3des pkcs12 pki pki-server-no-submode pki-trustpoint
	pkt-count pkt-ttl pktmgr pl-name plaintext platform plb plim plogd plusack plusfin pluspsh plusrst plussyn plusurg pm-agent pm-path pm-policy pmcs pmk
	pmtu pname pnp pnum poap poe poe-ha poi point point-to-multipoint point-to-point poison-reverse police police-aggregate police-catalyst
	police-cir-percent police-flow police-policy-map police-rate-pdp police-rate-percent police-rate-unit police-switch police-target-bitrate policed-dscp
	policed-dscp-transmit policer policy policy-action policy-device policy-firewall policy-list policy-map policy-map-names policy-rules poll-interval
	poll-timer pool pool-with-vrf pools pop pop2 pop3 port port-change port-channel port-control port-description port-group port-location
	port-mode-failure port-number port-number-list port-numbers port-numer port-priority port-profile port-security port-timeout port-type
	port-unreachable port-vlan port1 port2 portal portfast portgroup portno post-boot post-dial-delay postalcode-conf pots power power-budget-warning
	power-ethernet power-inline-status power-invalid-topology power-link-status-changed power-oper-status-changed power-priority-conflict power-supply
	power-version-mismatch ppp pppoe pppoe-all pppoe-discovery pppoe-ia-rate-limit pppoe-session pps prc prc-interval pre-bestpath pre-classify pre-share
	pre-shared-key pre-standard prec prec-based precedence precedence-based precedence-fields precedence-unreachable predictive preempt preempt-config
	preempt-time preemption prefer preference preferred preferred-lifetime preferred-path prefix prefix-gateway prefix-group prefix-len prefix-length
	prefix-list prefix-list-container prefix-list-proto prefix-map prefix-port prefix-priority prefix-sid-map prefix-suppression prefix-tos
	prefix-validate prefixes prematch prepend prepublish preserve previous prf pri pri-range primary primary-network primary-path primary2 primary3
	printer prior priority priority-flow-control priority-group priority-list priority-queue priority-tagged priority1 priority2 priority3 priority4 priv
	privacy private-as private-config-encryption private-ip-addresses private-vlan privilege privilege-level privileged privpass prnum probe probe-delay
	probe-ids probe-interval probe-on process process-id process-min-time process-time processing processor profile profile-container promiscuous
	promotion prompt prompt-timeout propagate propagate-tag propagate-ttl proposal protect protected protection proto protocol protocol-discovery
	protocol-l2tpv2 protocol-l2tpv3 protocol-mpls protocol-pack protocol-port protocol-port-tos protocol-tunnel protocol-unreachable protocol-version
	protocols protocols-list provider provision provision-secret proxy proxy-arp proxy-avoid-and-anonymizers proxy-etr proxy-itr proxy-port proxy-reply
	proxy-server proxy-servers pruning psecure-violation pseudowire pseudowire-class psh psk psk-aes128-cbc-sha1 psk-aes256-cbc-sha1 psp pt-vty-logging
	ptp ptppd pubkey-chain public-key pulse-time punt-keepalive punt-num punt-path-matching punt-policer purge purge-time push push-counter puts pv-limit
	pvc pvdm pvp pvst pw pw-class pw-nm pw-vc pwd pwd_type pwlan-session pxtr python qcelp qos qos-group qos-lite qos-reference querier query
	query-identity query-interval query-only questionable queue queue-buffers queue-depth queue-length queue-limit queue-limit-dscp
	queue-softmax-multiplier queueing queuing quiet-period quit quota-exceeded quota-server ra ra-auto ra-encrypt ra-general ra-sign racl rad-dis radio
	radius radius-server raguard random random-detect random-number-fail range range-end range-start range0 ranges rapid-commit rapid-pvst rate rate-limit
	rate-limit-conf rate-limiter ratelimit ratio raw raw-packet-interface rbscp rc4 rc4-128 rc4-md5 rcmd rcp-enable rcv-queue rd rdr-as re-authentication
	re-originate reachability reachable-lifetime reachable-via react reaction-alerts reaction-configuration reactivate read real-estate real-time-video
	reason reassemble reassembly-timeout reauth-fail reauthenticate reauthentication receive receive-crc receive-only receive-route reconnect record
	record-route recording recovery recovery-check recovery-time recreation-and-hobbies recurrence recurring recurring-end recurring-end-day
	recurring-end-month recurring-end-time recurring-offset recurring-start recurring-start-day recurring-start-month recurring-start-time recurse-nexthop
	recursion recursive recursive-dependents recursive-prefix redirect redirect-server redirect-uri redirect-url redirects redist-options redist-unchanged
	redistribute redistribute-internal redistributed redistribution-source reduction redundancy redundancy-mode redundant reenrollment
	reference-and-research reference-bandwidth referer reflect reflection reflexive refname refresh refresh-disable refuse-message regenerate regex regexp region
	register-source registered registration reinit reinitialize reinstall rej-secs reject reject-route rekey rekey-3des-cbc relative relay release
	reliability reliability-metric reload rem-option remaining remark remote remote-as remote-authentication-failure remote-authentication-success
	remote-error-xcon remote-failure remote-id remote-lfa remote-loopback remote-management remote-peer remote-peer-conatiner remote-pri-ip
	remote-rloc-probe remote-sec-ip remote-server remote-span remote-vpi-vci removal remove remove-private-as renum-command renum-result renum-seq-number
	reoptimize rep replace replace-as replace-vlan replay replay-interval replay-protection replicate replication-type report report-all report-policy
	report-suppression reputation reqid request request-data-size request-labels requests require required reroute rerouted res-int resequence
	reservation-errors reserve reset reset-reason reset-time resilient resize resolution resolve resolver resource resource-failure resource-locator
	resource-policy resources respond responder responder-list responder-only response responses restart restart-interval restart-penalty restart-time
	restconf restful-api restrict restricted restriction result-type resume resync resync-timeout retransmission retransmissions retransmit
	retransmit-interval retransmit-throttle-interval retransmitted retries retry retry-interval retry-time reuse-time rev reverse-map-check reverse-path
	reverse-route reversible revision revocation-check rewrite rf rfc rfc1583 rfc1587 rfc3618 rfc5243 rib-metric-as-external rib-metric-as-internal
	rib-update-delay right-to-left ring-redundant rip rip-isis-redist rip-metric-route-map ripv6 rising rising-event rising-threshold rj45 rloc
	rloc-prefix rloc-probing rlogin rm-point rmap-name rmon ro roaming robustness-variable rogue-ap role role-based rollover rollover-conf root
	root-inconsistency rotary rotation round-trip-time route route-bridged route-cache route-cache-conf route-check route-export route-import route-in-vrf
	route-limit route-map route-map-cache route-map-in route-map-seq route-map-without-order-seq route-policy route-preference route-reflector-client
	route-refresh-enable route-source route-tag route-target route-type route-watch routed-mac routemap-entry-timeout router router-advert
	router-advertisement router-alert router-id router-lsa router-renumbering router-solicitation routes routine routing routing-protocol rp rp-address
	rp-candidate rp-mapping-change rp-route-map rp-type rpc rpclient-source-address rpf rpki rpr rpr-plus rpso rpvst rsa rsa-encr rsa-pubkey rsa-sig
	rsakeypair rsh-enable rsrb rsrp rsrq rssi rst rsvp rt rt-name rtfilter rtmp rtp rtp-jitter-average rtr rtr-alert-option rtr-locator-set rtsp rtt rule
	run running-config runs runtime rw rx rxspeed s-g-hash s-port sa sa-filter sa-limit saf safety-limit same-interface sample sample-interval sample-rate
	sampler sampler-table samples samples-of-history-kept sampling-rate sanity sap sap-fail sat saturday save-password sbc sbfd scan-ios-rib scan-lc-rp
	scan-opt scan-rib-ios scan-rp-lc scan-time scanner scavenger schedule schedule-period scheduled-test-fail scheduler scope scp scp-server sctp
	sd-service sdb sdh sdlc sdllc sdm sdns search-engines search-order sec sec-level sec-violation second second-dot1q secondaries secondary
	secondary-disable secondary-network secondary-path seconds seconds-interval secret section secure secure-active-session-modules secure-client-auth
	secure-server secure-trustpoint security security-association security-group security-level security-mode security-policy security-violation
	securityk9 segment segment-routing select selection selective selective-ack self self-identity self-signed selfsigned send send-attribute
	send-community send-community-where send-label send-label-explicit send-lifetime send-map-request send-only send-rp-announce send-rp-discovery sender
	sender-ip-address sender-mac-address sensor-exporter sensor-group sensor-path sent-username sep september seq seq-nh seq-num sequence
	sequence-interval sequence-numbers sequences sequencing serial serial-number serialnumber serialnumber-conf serve serve-only server server-fail
	server-identity-check server-ip server-key server-list server-location server-name server-only server-private server-timeout service service-chain
	service-context service-engine service-ff-name service-function service-function-forwarder service-index service-insertion service-instance
	service-list service-node service-node-group service-path service-policy service-reflect service-routing service-template service-type
	service-unavailable service-up services sesm session session-disconnected session-down session-id session-identifier session-key session-limit
	session-started session-timeout session-up sessions set set-as-in-submode set-attached-bit set-attributes set-clp-transmit set-cos-transmit
	set-discard-class-transmit set-dscp-transmit set-frde-transmit set-mpls-exp-imposition-transmit set-mpls-exp-topmost-transmit set-overload-bit
	set-prec-transmit set-qos-transmit settings setup setup-priority setups severity severity-level sex-education sflow sfp sfp-config-mismatch
	sftp-server sg-epg sgbp sgmp sgt sgt-cache sgt-caching sgt-map sgt-map-vlan-list sha sha-1 sha-2 sha-224 sha-256 sha-384 sha-512 sha1 sha2 sha224
	sha256 sha384 sha512 sham-link shamlink shape share shared shared-backplane shared-key shared-secret shareware-and-freeware shell short shortcut
	should-secure show show-timezone shut shutdown shutdown-lan shutdown-threshold siblings sig-hash sigerr sign signal signaling signaling-retries
	signalling signature sim simplex single single-active single-hop single-host single-hyphen single-wire sip site site-identifier site-prefixes
	site-registration site-registrations six sixteen size skeptical sla slash-sign slave slave-log slb sleep sleeping-client slip slot slow-peer
	slow-timers sm small small-frame smart-channel smart-port-configuration smart-probes smart-relay smartcard-removal-disconnect smartnet sms sms-text
	smtp sn sname snapshot snmp snmp-authfail snmp-disabled snmp-if-index snmp-notification snmp-server snmp-trap snmptrap snooping snooping-conf snp
	social-network soft soft-reconfig-backup soft-reconfiguration software solicit solicit-map-request sonet sonet-acr soo source source-address
	source-guard source-host source-id-container source-interface source-ip source-locator source-mac source-policy source-port source-ports source-prefix
	source-prefix-tos source-protocol source-quench source-route source-route-failed source-vrf source-wildcard-bits sourcedb space spam-urls span
	spanning-tree sparse-dense-mode sparse-mode spd speaker special-char special-character-bits specific-trapnum speed spf spf-interval spi spi-matching
	spine-anycast-gateway split split-dns split-horizon split-update-group spt-only spt-threshold spt-threshold-container spyware-and-adware
	sr-label-preferred sra src src-dst-ip src-dst-mac src-dst-mixed-ip-port src-dst-port src-entropy-fail src-eq src-gt src-ip src-ipv6-prefix src-lt
	src-mac src-mixed-ip-port src-neq src-only src-pfx src-port src-vrf srcaddress srcip srlg srlg-disjoint srls srp srr-queue srst ssh ssh-dss
	ssh-ed25519 ssh-rsa ssid ssl ssm ssm-map ssm-translate sso ssr ssrc sstp stack stack-mac stack-mismatch stackwise stackwise-virtual stage stagger
	stale-lifetime stalepath-time standalone standalone-disable standard standard-acl standby standby-group standby-list start start-character start-day
	start-delay start-month start-reusing-time start-stop start-supressing-time start-time start-year startup-config startup-vlan startupconfig state
	state-change state-conf state-removal stateful static static-group static-oam static-oif static-wep-key statistics statistics-distribution-interval
	stats-reporting-period status status-change std-ace std-acl sticky stitching stop stop-character stop-only stop-record stopbits storage storm-control
	stp stpx strdata stream stream-id streaming-media streetaddress-conf stressed strict strict-lsa-checking strict-mode strict-priority strict-spf string
	string-input string-match string-pattern strip stripping strong stub stub-object stub-only stub-site stun sub-application-table sub-category
	sub-filter-type-none sub-filter-type-tdl-transform sub-filter-type-tdl-uri sub-filter-type-xpath sub-pool sub-pool-config sub-record sub-upd-trig-none
	sub-upd-trig-on-change sub-upd-trig-periodic subif subif-link-status subject-alt-name subject-name subjectname subnet subnet-mask subnet-zero subnets
	subscribe-to-alert-group subscriber subscriber-id subscription succeed success success-track-conf-time success-window-disable suffix suffix-len sum
	sum-duration summary summary-address summary-lsa summary-metric summary-only summary-prefix summary-route summer-time sun sunday sunrpc sup-1 sup-2
	sup-bootdisk superview supp-timeout supplicant supplicant-fail supply support-multiple supported suppress suppress-arp suppress-fa
	suppress-fib-pending suppress-inactive suppress-map suppress-penalty suppress-time suppression-time supress suspend suspicious svs swap swbus
	swimsuits-and-intimate-apparel switch switch-number switch-over switch-profile switch-virtual switching switching-mode switchname switchover
	switchport switchport-conf switchport-wrapper sxp symbol-period symmetric syn syn-attack syn-flood syn-timeout sync sync-igp-shortcuts synchronization
	synchronize synchronized synchronous synwait-time sys-threshold sys-uptime sys10 sys11 sys12 sys13 sys14 sys9 sysid syslog syslogd system
	system-auth-control system-capabilities system-description system-mac system-name system-priority system-shutdown sytem-mac t1 t1-to-1 t1-to-2 t2-to-1
	t2-to-2 t38 table table-map tacacs tacacs+ tacacs-ds tacacs-server tacacsplus tag tag-added tag-names tag-removed tail talk target target-discovery
	target-port targeted-hello tb-controller tca-time-min tcam tcam-parity-error tcam-threshold tcn tcp tcp-conn tcp-connect tcp-keepalives-in
	tcp-keepalives-out tcp-port tcp-port-list tcp-small-servers tcp-timeout tcp-udp td-num tdl-uri tdp te te-class te-classes te-idx tear-kbps teardowns
	tech-support technology-package telemetry telepresence-group telnet telnet-zeroidle temperature template template-activated template-activation-failed
	template-deactivated template-deactivation-failed template-details template-name templates templating tenant tenant-routed-multicast tengig
	tengigabitethernet teredo terminal terminate test test-ids test-mode text tftp tftp-path tftp-server threat threat-detection threat-inspection three
	three-byte three-way-handshake threegpp2 thresh threshold threshold-type threshold-value threshold-variance threshold-warning-only-container
	threshold1 thresholds throttle throughput thu thursday ti-lfa tid tie-break tiebreaker time time-exceeded time-out time-range time-scale time-source
	timeout timeout-policy timeout-rate timer timer-expiry timer-interval timers timeslots timestamp timestamp-reply timestamp-request timestamps timezone
	title title-conf tl1 tls tls-tunnel tls-tunnel-list tlv tlv-description tlv-nm tlv-select tlv-type tlvtype to to-client to-serve to-server to-xot
	tod-clock token token-name too-many-sas top-asymmetric-socket top-hosts top-ports topmost topology topologychange tos tos-fields total total-length tp
	trace trace-buffer traceback traceroute track tracked-object tracking traffic traffic-class traffic-class-ageout-timer traffic-eng traffic-export
	traffic-filter traffic-index traffic-monitor traffic-share traffic-statistics training-and-tools transaction transaction-end transceiver transfer
	transform-set transform-sets transit transit-router transit-site-affinity transition transitive translate translate-update translation transmission
	transmit transmit-crc transmit-delay transmit-interval transparent transport transport-encrypt-key transport-method transport-mode
	transport-packets-lost-rate trap trap-default trap-enable trap-oid trap-rate trap-source trap-var traps treat-as-withdraw trigger trigger-delay
	trigger-event trigger-log-percentage trigger-svc triggered-delay trim truncated trunk trunk-group trunk-status trust trust-all trust-point trusted
	trusted-key trusted-port trustpoint trustpoints trustpool trustsec trustsec-interface trustsec-policy trustsec-server trustsec-sxp trustworthy ttl
	ttl-exceeded ttl-expiration ttl-security ttl-threshold tty tue tuesday tug-2 tun-6rd tunnel tunnel-encryption tunnel-group tunnel-mode tunnel-num
	tunnel-tp tunneled-traffic turbo-flood twamp twenty twenty-four twenty-one twentyfivegige two two-byte two-event twogigabitethernet tx tx-period
	txspeed type type-1 type-2 type7 u4route-map u6route-mem ubr uck9 ucse udf udi udld udlr udp udp-echo udp-encapsulation udp-jitter udp-port
	udp-port-list udp-small-servers udp-tcp udp-timeout udp_port udptn uid uint ump umts/wcdma unassociate unauthorized unbalanced-power-supplies unc-pwd
	uncategorized unchanged unconfirmed-spam-sources under-budget under-voltage unencryt-key unencypted unequal-cost unformatted unframed uni uni-vlan
	unicast unicast-flood unicast-multicast unicast-only unicast-routing unidirectional unidirectional-link uninterrupted unique unique-name units
	universal universalk9 unknown unknown-unicast unlimited unnumbered unnumbered-interface unprotected unreachable unreachables unstructured-subject-name
	unstructuredname unstructuredname-conf unsupported-transceiver unsuppress-map untagged unused up up-down update update-calendar update-delay
	update-group update-queue-depth update-rate update-source updates upgrade uplink uplinkfast upper upper-case upper-limit uptime urg urgent-pointer uri
	url url-3des url-profile urpf us usage usage-keys usb-inactivity-timeout usbflash1 use use-acl use-adjacency-server use-bgp use-bia use-ipv4acl
	use-ipv6acl use-petr use-tacacs use-virtual use-vrf user user-agent user-defined user-defined-flow user-fqdn user-initiated user-pin user-priority user-role
	userinfo username userprinciplename userprinciplename-conf users using utc utd utd-mt utd-st utf-8 uti utility utilization uucp v1 v120 v2 v2c v3
	v3mibs v4 v6 v6-pri v6-pri2 v9 va-ipv6 vacant-message vacl val valid valid-lifetime valid-start validate validate-update-source value value1 value2
	values var
	variance variation vbr vbr-nrt vbr-rt vc vc-merge vcid vcpu vdc vdc-admin vdc-operator vdsl vdsl2 vendor vendor-tag vepa verbatim verbose verify
	verify-availability verify-data version vfi vfi-nm via video view view-name-list view-name-superview-list vines violate violate-action violate-drop
	violate-set-clp-transmit violate-set-cos-transmit violate-set-discard-class-transmit violate-set-dscp-transmit violate-set-frde-transmit
	violate-set-mpls-exp-imposition-transmit violate-set-mpls-exp-topmost-transmit violate-set-prec-transmit violate-set-qos-transmit violate-transmit
	violation violence virt-packets virtif-state-change virtneighbor-state-change virtual virtual-host virtual-ip virtual-link virtual-mac virtual-network
	virtual-reassembly virtual-service virtual-service-cfg-data virtual-template virtual-tokenring virtualportgroup vlan vlan-aware vlan-based vlan-bundle
	vlan-group vlan-id vlan-ids vlan-list vlan-mac-limit vlan-manual vlan-membership vlan-range vlan1 vlancreate vlandelete vlans vmps vmtracker
	vmware-group vn-segment vn-segment-vlan-based vnet vnet-trunk-down vnet-trunk-up vni vnic voatm vofr voice voice-card voip voltage vpc vpc-id vpdn
	vpls vpls-id vpn vpn-distinguisher vpnv4 vpnv4-flowspec vpnv4-multicast vpnv4-unicast vpnv6 vpnv6-flowspec vpnv6-multicast vpnv6-unicast vrf vrf-also
	vrf-aware vrf-conn-aggr vrf-down vrf-lite vrf-low-address-list vrf-low-high-address-list vrf-mode vrf-nm vrf-table vrf-up vrfmib vrfs vrrp vrrp-group
	vrrp-group-v2 vrrpv2 vrrpv3 vrrs vsa vsan vsimaster vsl vstack vswitch vtp vty vxlan w-bits waas wait wait-for-bgp wait-igp-convergence wait-time
	wait-timer wait-to-restore wan-fabric wan-interface wanphy warmstart warning warning-count warning-only warning-threshold warning-timeout warnings
	warp watch-group watch-list watchdog way wccp wccp-list web-advertisements web-based-email web-cache web-filter web-hosting webauth webauth-global
	webconsent webex-group wed wednesday weekday weekdays weekend weekly weight weight1 weight2 weight3 weight4 weighted weighting weights welcome while
	whitelist wide wide-metric width wild-card wildbits wildcard wildcard-bits willingness window window-scale-enforcement window-size window-stuff wins
	wired wireless with-keypair with-mask with-vrf withdraw withdraw-only wlan wlan-ssid wlan-wep wlc word word1 word2 word3 word4 working wred write
	write-delay write-memory wrr wrr-queue ws-c2960x-24pd-l ws-c3650-12x48fd ws-c3650-12x48uq ws-c3650-12x48ur ws-c3650-12x48uz ws-c3650-24pd
	ws-c3650-24pdm ws-c3650-24ps ws-c3650-24td ws-c3650-24ts ws-c3650-48fqm ws-c3650-48pd ws-c3650-48pq ws-c3650-48ps ws-c3650-48td ws-c3650-48tq
	ws-c3650-48ts ws-c3650-8x24pd ws-c3650-8x24uq ws-c3750x-12s ws-c3750x-24p ws-c3850-12s ws-c3850-12x48au ws-c3850-12x48u ws-c3850-12xs ws-c3850-24p
	ws-c3850-24s ws-c3850-24t ws-c3850-24u ws-c3850-24ux ws-c3850-24xs ws-c3850-24xu ws-c3850-48f ws-c3850-48p ws-c3850-48t ws-c3850-48u ws-c3850-48xs
	wsma www x25 xauth xcon xconnect xconnect-pw-class xdmcp xgcp xml xmodem xns xpath xps xtr xxml y-controller y1731 year year1 yes zero zero-sla
	zeroize zeros zone zone-member zone-mismatch zone-pair zonelabs-zonealarm zonelabs-zonealarmpro
`;

export const VOCABULARY: ReadonlySet<string> = new Set(WORDS.trim().split(/\s+/));
